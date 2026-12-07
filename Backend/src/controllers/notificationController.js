import User from '../models/User.js';
import Admin from '../models/Admin.js';
import Vendor from '../models/Vendor.js';
import DeliveryPartner from '../models/DeliveryPartner.js';
import Notification from '../models/Notification.js';
import GlobalSetting from '../models/GlobalSetting.js';
import mongoose from 'mongoose';
import { assertAppPopupPublisher, wantsAppPopup, preparePopupUpdate } from '../services/appPopupService.js';
import { sendPushNotification, notifyAllUsers, notifyAdmins, notifyUsers } from '../services/notificationService.js';
import { uploadBufferToCloudinary } from '../config/cloudinary.js';

export const updateFCMToken = async (req, res) => {
  try {
    console.log('FCM update body:', req.body);
    const { fcmToken, platform = 'app' } = req.body;

    if (!fcmToken) {
      return res.status(400).json({ success: false, message: 'FCM Token is required' });
    }

    if (platform && !['app', 'web'].includes(platform)) {
      return res.status(400).json({ success: false, message: 'Invalid platform. Must be "app" or "web"' });
    }

    let target;
    // Identify which user object exists in request (populated by respective middleware)
    if (req.user) target = await User.findById(req.user._id);
    else if (req.admin) target = await Admin.findById(req.admin._id);
    else if (req.vendor) target = await Vendor.findById(req.vendor._id);
    else if (req.partner) target = await DeliveryPartner.findById(req.partner._id);

    if (!target) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    // Update the correct platform token
    if (!target.fcmToken) {
      target.fcmToken = { app: '', web: '' };
    }

    if (platform === 'app') {
      target.fcmToken.app = fcmToken;
    } else {
      target.fcmToken.web = fcmToken;
    }

    await target.save();

    res.status(200).json({
      success: true,
      message: `FCM ${platform} token updated successfully`
    });
  } catch (error) {
    console.error('FCM update error:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Get notifications for the logged in user (any role)
 */
export const getMyNotifications = async (req, res) => {
  try {
    let recipientId;
    let recipientModel;

    let broadcastGroups = ['all'];

    if (req.user) {
      recipientId = req.user._id;
      recipientModel = 'User';
      broadcastGroups.push('users');
    } else if (req.admin) {
      recipientId = req.admin._id;
      recipientModel = 'Admin';
      if (req.admin.role === 'Staff') broadcastGroups.push('staff');
      else if (req.admin.role === 'Store Manager') broadcastGroups.push('store_managers', 'staff');
      else broadcastGroups.push('staff', 'store_managers');
    } else if (req.vendor) {
      recipientId = req.vendor._id;
      recipientModel = 'Vendor';
      broadcastGroups.push('vendors');
    } else if (req.partner) {
      recipientId = req.partner._id;
      recipientModel = 'DeliveryPartner';
      broadcastGroups.push('delivery_partners');
    }

    if (!recipientId) {
      return res.status(401).json({ success: false, message: 'Unauthenticated' });
    }

    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 20;
    const skip = (page - 1) * limit;

    const query = {
      $or: [
        { recipient: recipientId, recipientModel: { $in: [recipientModel, 'Staff'] } },
        { recipient: recipientId.toString(), recipientModel: { $in: [recipientModel, 'Staff'] } },
        { isBroadcast: true, targetGroup: { $in: broadcastGroups } }
      ]
    };

    const total = await Notification.countDocuments(query);
    const notifications = await Notification.find(query)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit);

    res.status(200).json({
      success: true,
      notifications,
      pagination: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit)
      }
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Mark a notification as read
 */
export const markAsRead = async (req, res) => {
  try {
    const { id } = req.params;

    // Security: Only the recipient can mark as read
    const recipientId = req.user?._id || req.admin?._id || req.vendor?._id || req.partner?._id;

    const notification = await Notification.findOne({ _id: id, recipient: recipientId });
    if (!notification) {
      return res.status(404).json({ success: false, message: 'Notification not found or access denied' });
    }

    notification.isRead = true;
    await notification.save();

    res.status(200).json({ success: true, message: 'Marked as read' });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Mark all notifications as read for current user
 */
export const markAllRead = async (req, res) => {
  try {
    const recipientId = req.user?._id || req.admin?._id || req.vendor?._id || req.partner?._id;

    if (!recipientId) {
      return res.status(401).json({ success: false, message: 'Unauthenticated' });
    }

    await Notification.updateMany(
      { recipient: recipientId, isRead: false },
      { isRead: true }
    );
    res.status(200).json({ success: true, message: 'All marked as read' });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Get unread notification count for current user
 */
export const getUnreadCount = async (req, res) => {
  try {
    const recipientId = req.user?._id || req.admin?._id || req.vendor?._id || req.partner?._id;

    if (!recipientId) {
      return res.status(401).json({ success: false, message: 'Unauthenticated' });
    }

    // Only count individual unread, broadcasts are tricky to track without individual marks
    const count = await Notification.countDocuments({
      recipient: recipientId,
      isRead: false
    });

    res.status(200).json({ success: true, count });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Admin: Send notification
 */
export const adminSendNotification = async (req, res) => {
  try {
    if (!req.admin) {
      return res.status(403).json({ success: false, message: 'Admin access required' });
    }

    assertAppPopupPublisher(req.body, req.admin);

    const {
      title,
      body,
      targetType,
      recipientId,
      recipientType,
      group,
      clickActionType,
      productId,
      categorySlug,
      customLink,
      imageUrl
    } = req.body;

    if (typeof title !== 'string' || typeof body !== 'string' || !title.trim() || !body.trim()) {
      return res.status(400).json({ success: false, message: 'Title and body are required' });
    }

    let promotionalImageUrl = typeof imageUrl === 'string' ? imageUrl.trim() : '';
    if (promotionalImageUrl && !/^https:\/\/[^\s]+$/i.test(promotionalImageUrl)) {
      return res.status(400).json({ success: false, message: 'Image URL must be a public HTTPS URL' });
    }
    if (req.file) {
      const uploaded = await uploadBufferToCloudinary({
        buffer: req.file.buffer,
        folder: 'saathigro/notification-images',
        transformation: [{ width: 1200, height: 800, crop: 'limit', quality: 'auto' }],
        req
      });
      promotionalImageUrl = uploaded.secure_url;
    }

    // Standardize recipient model for Admin-based roles (Staff, Store Manager)
    let finalRecipientModel = recipientType;
    if (['Staff', 'Store Manager', 'Store Manager', 'Admin'].includes(recipientType)) {
      finalRecipientModel = 'Admin';
    }

    // Build extra pushData payload for FCM and in-app Notification data
    const pushData = {
      type: targetType === 'broadcast' ? 'admin_broadcast' : 'individual',
      entityType: clickActionType || 'home',
      entityId: '',
      route: '/'
    };
    if (promotionalImageUrl) pushData.imageUrl = promotionalImageUrl;

    if (clickActionType === 'product' && productId) {
      pushData.productId = String(productId);
      pushData.entityType = 'product';
      pushData.entityId = String(productId);
      pushData.route = `/product/${productId}`;
    } else if (clickActionType === 'category' && categorySlug) {
      pushData.categorySlug = String(categorySlug);
      pushData.entityType = 'category';
      pushData.entityId = String(categorySlug);
      pushData.route = `/category/${categorySlug}`;
    } else if (clickActionType === 'custom' && customLink) {
      const trimmedLink = String(customLink).trim();
      pushData.customLink = trimmedLink;
      pushData.entityType = 'custom';
      pushData.entityId = trimmedLink;
      pushData.route = trimmedLink.startsWith('http://') || trimmedLink.startsWith('https://')
        ? trimmedLink
        : (trimmedLink.startsWith('/') ? trimmedLink : `/${trimmedLink}`);
    } else {
      pushData.entityType = 'home';
      pushData.entityId = '';
      pushData.route = '/';
    }

    const notificationData = {
      title,
      body,
      sentBy: req.admin._id,
      type: targetType === 'broadcast' ? 'admin_broadcast' : 'individual',
      isBroadcast: targetType === 'broadcast',
      targetGroup: targetType === 'broadcast' ? (group || 'all') : undefined,
      recipient: targetType !== 'broadcast' ? recipientId : undefined,
      recipientModel: targetType !== 'broadcast' ? finalRecipientModel : undefined,
      data: pushData
    };

    let record;
    const setAsAppPopup = wantsAppPopup(req.body);
    if (setAsAppPopup) {
      const popup = await preparePopupUpdate({
        isEnabled: true, title, message: body, imageUrl: promotionalImageUrl,
        actionType: clickActionType || 'home',
        actionTarget: (clickActionType === 'category' ? categorySlug : clickActionType === 'product' ? productId : clickActionType === 'custom' ? customLink : '') || '',
        buttonText: 'Shop Now'
      }, {}, { republish: true });
      const session = await mongoose.startSession();
      try {
        await session.withTransaction(async () => {
          let globalSetting = await GlobalSetting.findOne().session(session);
          if (!globalSetting) globalSetting = new GlobalSetting();
          globalSetting.appPopup = popup;
          await globalSetting.save({ session });
          [record] = await Notification.create([notificationData], { session });
        });
      } finally { await session.endSession(); }
    } else { record = await Notification.create(notificationData); }

    // Trigger FCM Push dispatch (without re-saving since skipSave=true is used internally or passed below)
    if (targetType === 'broadcast') {
      if (group === 'users' || group === 'all') {
        notifyAllUsers({ title, body }, pushData);
      }
      if (group === 'staff' || group === 'store_managers' || group === 'branch_managers' || group === 'all') {
        notifyAdmins({ title, body }, pushData);
      }
    } else {
      await sendPushNotification(recipientId, finalRecipientModel, { title, body }, pushData, true);
    }

    res.status(200).json({ success: true, message: setAsAppPopup ? 'Notification processed and app popup published' : 'Notification processed', record, ...(setAsAppPopup ? { appPopupPublished: true } : {}) });
  } catch (error) {
    res.status(error.status || 500).json({ success: false, message: error.message });
  }
};

/**
 * Admin: Get Sent History
 */
export const getAdminNotificationHistory = async (req, res) => {
  try {
    if (!req.admin) {
      return res.status(403).json({ success: false, message: 'Admin access required' });
    }

    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 10;
    const skip = (page - 1) * limit;

    const query = { sentBy: { $exists: true } };

    const total = await Notification.countDocuments(query);
    const notifications = await Notification.find(query)
      .populate('recipient', 'name phone')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit);

    res.status(200).json({
      success: true,
      notifications,
      pagination: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit)
      }
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Delete Notification(s) - Single or Bulk
 */
export const deleteNotifications = async (req, res) => {
  try {
    const { ids } = req.body; // Expecting array of IDs

    if (!ids || !Array.isArray(ids) || ids.length === 0) {
      return res.status(400).json({ success: false, message: 'Notification IDs array is required' });
    }

    let query = { _id: { $in: ids } };

    // Only superadmins ('Admin' role) can delete ANY notification
    // Everyone else can only delete notifications addressed to them
    if (!req.admin || req.admin.role !== 'Admin') {
      const recipientId = req.user?._id || req.admin?._id || req.vendor?._id || req.partner?._id;
      query.recipient = recipientId;
    }

    const result = await Notification.deleteMany(query);

    res.status(200).json({
      success: true,
      message: 'Notifications deleted successfully',
      deletedCount: result.deletedCount
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Admin: Search Recipient Candidates
 */
export const searchRecipients = async (req, res) => {
  try {
    if (!req.admin) {
      return res.status(403).json({ success: false, message: 'Admin access required' });
    }

    const { q, type } = req.query;
    if (!q || !type) return res.status(400).json({ success: false, message: 'Query and type required' });

    let results = [];
    const filter = { name: { $regex: q, $options: 'i' } };

    if (type === 'User') results = await User.find(filter).limit(20).select('name phone');
    else if (type === 'Vendor') results = await Vendor.find(filter).limit(20).select('name phone');
    else if (type === 'DeliveryPartner') results = await DeliveryPartner.find(filter).limit(20).select('name phone');
    else if (type === 'Staff') results = await Admin.find({ ...filter, role: 'Staff' }).limit(20).select('name phone');
    else if (type === 'Store Manager' || type === 'Store Manager') results = await Admin.find({ ...filter, role: { $in: ['Store Manager', 'Store Manager'] } }).limit(20).select('name phone');

    res.status(200).json({ success: true, results });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

