import assert from 'node:assert/strict';
import test from 'node:test';
import mongoose from 'mongoose';
import Product from '../src/models/Product.js';
import GlobalSetting from '../src/models/GlobalSetting.js';
import User from '../src/models/User.js';
import { computeBillDetails, enrichItemsWithLocations } from '../src/controllers/orderController.js';
import { getCart } from '../src/controllers/userCartController.js';

const origProductFindById = Product.findById;
const origGlobalSettingFindOne = GlobalSetting.findOne;
const origUserFindById = User.findById;

test.afterEach(() => {
  Product.findById = origProductFindById;
  GlobalSetting.findOne = origGlobalSettingFindOne;
  User.findById = origUserFindById;
});

test('enrichItemsWithLocations replaces stale frontend prices with authoritative live prices matching subTotal', async () => {
  const baseProdId = new mongoose.Types.ObjectId().toString();
  const variantProdId = new mongoose.Types.ObjectId().toString();

  const dbProducts = new Map([
    [baseProdId, {
      _id: baseProdId,
      name: 'Fresh Green Peas',
      basePrice: 120,
      price: 120,
      unitValue: 1,
      unitType: 'kg',
      physicalLocation: 'A-12'
    }],
    [variantProdId, {
      _id: variantProdId,
      name: 'Cheese Cubes',
      basePrice: 90,
      price: 90,
      unitValue: 200,
      unitType: 'g',
      variants: [
        { type: 'Pack', value: '1 PCS', price: 25, stock: 30 },
        { type: 'Pack', value: '5 PCS', price: 110, stock: 10 }
      ]
    }]
  ]);

  Product.findById = (id) => {
    const prod = dbProducts.get(String(id)) || null;
    const chain = {
      select: () => chain,
      lean: () => Promise.resolve(prod ? { ...prod } : null),
      then: (resolve, reject) => Promise.resolve(prod ? { ...prod } : null).then(resolve, reject)
    };
    return chain;
  };

  GlobalSetting.findOne = async () => ({
    defaultTaxRate: 0,
    platformCommissionRate: 10,
    baseDeliveryFee: 0,
    handlingFee: 5,
    surgeMultiplier: 1,
    freeDeliveryThreshold: 500,
    immediateDeliveryEnabled: false,
    immediateDeliveryFee: 0
  });

  // Frontend submits stale cart prices (80 instead of 120, and 20 instead of 25)
  const staleFrontendItems = [
    { product: baseProdId, quantity: 1, price: 80, name: 'Fresh Green Peas' },
    {
      product: variantProdId,
      quantity: 2,
      price: 20,
      name: 'Cheese Cubes',
      selectedVariant: { type: 'Pack', value: '1 PCS', price: 20 }
    }
  ];

  const [bill, enrichedItems] = await Promise.all([
    computeBillDetails(staleFrontendItems),
    enrichItemsWithLocations(staleFrontendItems)
  ]);

  assert.equal(bill.subTotal, 170); // 120*1 + 25*2
  assert.equal(bill.totalAmount, 175); // 170 + 5 handling fee
  assert.equal(enrichedItems[0].price, 120);
  assert.equal(enrichedItems[1].price, 25);
  assert.equal(enrichedItems[1].selectedVariant.price, 25);

  const persistedItemsSum = enrichedItems.reduce((sum, item) => sum + (item.price * item.quantity), 0);
  assert.equal(persistedItemsSum, bill.subTotal);
});

test('getCart resolves live DB product and variant prices instead of returning stale saved cart prices', async () => {
  const prodId = new mongoose.Types.ObjectId();
  const variantProdId = new mongoose.Types.ObjectId();

  const mockUserDoc = {
    _id: new mongoose.Types.ObjectId(),
    cart: [
      {
        product: {
          _id: prodId,
          _doc: { _id: prodId, name: 'Potato', basePrice: 28, unitValue: 1, unitType: 'kg' },
          name: 'Potato',
          basePrice: 28,
          unitValue: 1,
          unitType: 'kg',
          variants: []
        },
        price: 15, // Old stale price in User.cart
        quantity: 1
      },
      {
        product: {
          _id: variantProdId,
          _doc: {
            _id: variantProdId,
            name: 'New Royal Gold Bread',
            basePrice: 40,
            unitValue: 1,
            unitType: 'pcs',
            variants: [{ type: 'Pack', value: '200G', price: 24, stock: 12, mrp: 28 }]
          },
          name: 'New Royal Gold Bread',
          basePrice: 40,
          unitValue: 1,
          unitType: 'pcs',
          variants: [{ type: 'Pack', value: '200G', price: 24, stock: 12, mrp: 28 }]
        },
        selectedVariant: { type: 'Pack', value: '200G' },
        price: 19, // Old stale variant price in User.cart
        quantity: 2
      }
    ]
  };

  User.findById = () => ({
    populate: async () => mockUserDoc
  });

  let payload = null;
  const res = {
    statusCode: 200,
    status(code) { this.statusCode = code; return this; },
    json(data) { payload = data; return this; }
  };

  await getCart({ user: { _id: mockUserDoc._id } }, res);

  assert.equal(res.statusCode, 200);
  assert.equal(payload.length, 2);
  assert.equal(payload[0].price, 28);
  assert.equal(payload[1].price, 24);
  assert.equal(payload[1].selectedVariant.price, 24);
});
