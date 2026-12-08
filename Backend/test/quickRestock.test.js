import assert from 'node:assert/strict';
import test from 'node:test';
import mongoose from 'mongoose';
import Product from '../src/models/Product.js';
import Branch from '../src/models/Branch.js';
import InventoryLog from '../src/models/InventoryLog.js';
import { quickRestock } from '../src/controllers/productController.js';

const origProductFindById = Product.findById;
const origBranchExists = Branch.exists;
const origInventoryLogCreate = InventoryLog.create;
const prevSkipSocketEmit = process.env.SKIP_SOCKET_EMIT;

test.beforeEach(() => {
  process.env.SKIP_SOCKET_EMIT = 'true';
});

test.afterEach(() => {
  Product.findById = origProductFindById;
  Branch.exists = origBranchExists;
  InventoryLog.create = origInventoryLogCreate;
  if (prevSkipSocketEmit === undefined) delete process.env.SKIP_SOCKET_EMIT;
  else process.env.SKIP_SOCKET_EMIT = prevSkipSocketEmit;
});

test('quickRestock updates branch product status from Out of Stock to Active when branchStocks becomes positive', async () => {
  const productId = new mongoose.Types.ObjectId();
  const branchId = new mongoose.Types.ObjectId();
  const adminId = new mongoose.Types.ObjectId();

  const mockProduct = {
    _id: productId,
    name: 'Amla (Indian Gooseberry)',
    vendor: null,
    stock: 0, // Branch products keep top-level stock at 0
    lowStockThreshold: 10,
    status: 'Out of Stock',
    branchStocks: [{ branchId, stock: 0, lowStockThreshold: 10 }],
    variants: [
      { type: 'Weight', value: '500G', stock: 0, price: 45 },
      { type: 'Weight', value: '1KG', stock: 5, price: 85 }
    ],
    async save() {
      return this;
    }
  };

  Product.findById = async () => mockProduct;
  Branch.exists = async () => ({ _id: branchId });
  const logs = [];
  InventoryLog.create = async (entry) => {
    logs.push(entry);
    return entry;
  };

  let statusCode = 200;
  let payload = null;
  const res = {
    status(code) { statusCode = code; return this; },
    json(data) { payload = data; return this; }
  };

  await quickRestock({
    params: { id: productId.toString() },
    body: { branchId: branchId.toString(), amount: 20, variantValue: '500G' },
    admin: { _id: adminId, role: 'Admin' }
  }, res);

  assert.equal(statusCode, 200);
  assert.equal(payload.success, true);
  assert.equal(mockProduct.branchStocks[0].stock, 20);
  assert.equal(mockProduct.variants[0].stock, 20);
  assert.equal(mockProduct.status, 'Active');
  assert.equal(logs.length, 1);
  assert.equal(logs[0].previousStock, 0);
  assert.equal(logs[0].newStock, 20);
});

test('quickRestock updates branch product status to Low Stock when restocked amount is at or below threshold', async () => {
  const productId = new mongoose.Types.ObjectId();
  const branchId = new mongoose.Types.ObjectId();

  const mockProduct = {
    _id: productId,
    name: 'Tomato',
    vendor: null,
    stock: 0,
    lowStockThreshold: 10,
    status: 'Out of Stock',
    branchStocks: [{ branchId, stock: 0, lowStockThreshold: 10 }],
    variants: [],
    async save() {
      return this;
    }
  };

  Product.findById = async () => mockProduct;
  Branch.exists = async () => ({ _id: branchId });
  InventoryLog.create = async (entry) => entry;

  let statusCode = 200;
  const res = {
    status(code) { statusCode = code; return this; },
    json() { return this; }
  };

  await quickRestock({
    params: { id: productId.toString() },
    body: { branchId: branchId.toString(), amount: 5 },
    admin: { _id: new mongoose.Types.ObjectId(), role: 'Admin' }
  }, res);

  assert.equal(statusCode, 200);
  assert.equal(mockProduct.branchStocks[0].stock, 5);
  assert.equal(mockProduct.status, 'Low Stock');
});

test('quickRestock updates vendor product stock and status to Active', async () => {
  const productId = new mongoose.Types.ObjectId();
  const vendorId = new mongoose.Types.ObjectId();

  const mockProduct = {
    _id: productId,
    name: 'Vendor Honey',
    vendor: vendorId,
    stock: 0,
    lowStockThreshold: 10,
    status: 'Out of Stock',
    branchStocks: [],
    variants: [],
    async save() {
      return this;
    }
  };

  Product.findById = async () => mockProduct;
  InventoryLog.create = async (entry) => entry;

  let statusCode = 200;
  const res = {
    status(code) { statusCode = code; return this; },
    json() { return this; }
  };

  await quickRestock({
    params: { id: productId.toString() },
    body: { amount: 15 },
    admin: { _id: new mongoose.Types.ObjectId(), role: 'Admin' }
  }, res);

  assert.equal(statusCode, 200);
  assert.equal(mockProduct.stock, 15);
  assert.equal(mockProduct.status, 'Active');
});
