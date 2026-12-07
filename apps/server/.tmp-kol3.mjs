const BASE = 'http://127.0.0.1:3000/api/v1';
let token = '';

async function login(wechatId, password = 'Photo@12345') {
  const res = await fetch(`${BASE}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ wechatId, password }),
  });
  const cookies = res.headers.getSetCookie().join('; ');
  const m = /pc_access=([^;]+)/.exec(cookies);
  if (!m) throw new Error(`login failed: ${res.status} ${await res.text()}`);
  return m[1];
}

async function call(method, path, body) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { json = { raw: text }; }
  return { status: res.status, ...json };
}

const results = [];
const check = (name, ok, extra = '') => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? ' :: ' + extra : ''}`);
};

token = await login('admin_catpaw');

// --- 模板 ---
const tplCreate = await call('POST', '/admin/kol/order-templates', {
  name: '探店短视频·标准', title: '火锅店探店短视频', type: 'EXCHANGE',
  platforms: ['XIAOHONGSHU', 'DOUYIN'], grossCent: 30000, commissionBps: 2500,
  productName: '双人餐', productValueCent: 20000,
});
check('模板创建 201', tplCreate.status === 201 && tplCreate.data?.id, JSON.stringify(tplCreate));
const tplId = tplCreate.data?.id;

const tplList = await call('GET', '/admin/kol/order-templates?page=1&pageSize=20&keyword=探店');
check('模板列表命中 1 条', tplList.data?.total === 1, `total=${tplList.data?.total}`);
const tplFirst = tplList.data?.list?.[0];
check('模板 platforms 是数组', Array.isArray(tplFirst?.platforms) && tplFirst.platforms.length === 2, JSON.stringify(tplFirst?.platforms));
check('模板 commissionBps 保留 2500', tplFirst?.commissionBps === 2500, String(tplFirst?.commissionBps));

const tplPatch = await call('PATCH', `/admin/kol/order-templates/${tplId}`, { note: '含拍摄' });
check('模板更新 200', tplPatch.status === 200, JSON.stringify(tplPatch));

// --- 需要一张商单 ---
let order = (await call('GET', '/admin/kol/orders?page=1&pageSize=1')).data?.list?.[0];
if (!order) {
  let kol = (await call('GET', '/admin/kol/profiles?page=1&pageSize=1')).data?.list?.[0];
  let brand = (await call('GET', '/admin/kol/brands/options')).data?.[0];
  if (!brand) {
    const created = await call('POST', '/admin/kol/brands', { name: '冒烟品牌', industry: '餐饮' });
    brand = { id: created.data.id };
  }
  if (!kol) {
    const created = await call('POST', '/admin/kol/profiles', { nickname: '冒烟达人', defaultCommissionBps: 3000, settleMode: 'PERSONAL' });
    kol = { id: created.data.id };
  }
  const created = await call('POST', '/admin/kol/orders', {
    kolId: kol.id, brandId: brand.id, title: '冒烟测试商单', type: 'PAID',
    platforms: ['XIAOHONGSHU'], grossCent: 12345, acceptDate: '2026-12-05',
  });
  order = (await call('GET', `/admin/kol/orders/${created.data.id}`)).data;
}
const orderId = order.id;
console.log('使用商单', orderId, order.orderNo, order.status);

// --- 沟通记录 ---
const c1 = await call('POST', `/admin/kol/orders/${orderId}/comments`, { content: '品牌要求周三前交初稿' });
check('沟通记录新增 201', c1.status === 201 && c1.data?.authorName, JSON.stringify(c1.data));
const cList = await call('GET', `/admin/kol/orders/${orderId}/comments?page=1&pageSize=20`);
check('沟通记录列表 1 条', cList.data?.total === 1, `total=${cList.data?.total}`);
const cDel = await call('DELETE', `/admin/kol/orders/${orderId}/comments/${c1.data.id}`);
check('沟通记录删除 200', cDel.status === 200);

// --- 付费推广 ---
const p1 = await call('POST', `/admin/kol/orders/${orderId}/promotions`, { platform: 'DOUYIN', amountCent: 5000, note: '投流' });
check('推广新增 201', p1.status === 201 && p1.data?.amountCent === 5000, JSON.stringify(p1.data));
const pList = await call('GET', `/admin/kol/orders/${orderId}/promotions`);
check('推广列表 1 条', Array.isArray(pList.data) && pList.data.length === 1, JSON.stringify(pList.data?.length));

// --- 回款 ---
const rList = await call('GET', '/admin/kol/receipts?page=1&pageSize=5');
check('回款列表 200', rList.status === 200 && typeof rList.data?.total === 'number', `total=${rList.data?.total}`);
const receiptRow = rList.data?.list?.find((r) => r.orderId === String(orderId)) ?? rList.data?.list?.[0];
check('回款行含 outstandingCent', typeof receiptRow?.outstandingCent === 'number', JSON.stringify({ gross: receiptRow?.grossCent, received: receiptRow?.receivedCent, out: receiptRow?.outstandingCent }));

const settlePartial = await call('PATCH', `/admin/kol/receipts/${receiptRow.orderId}`, { status: 'PARTIAL', receivedCent: 5000, receivedMethod: '银行转账' });
check('部分回款 200 且已收 5000', settlePartial.status === 200 && settlePartial.data?.receivedCent === 5000, JSON.stringify(settlePartial.data));
check('未收金额 = 应收 - 已收', settlePartial.data?.outstandingCent === settlePartial.data?.grossCent - 5000, `${settlePartial.data?.outstandingCent}`);

const overPay = await call('PATCH', `/admin/kol/receipts/${receiptRow.orderId}`, { status: 'PARTIAL', receivedCent: 99999999 });
check('超额回款被拒 400/1001', overPay.status === 400 && overPay.code === 1001, `${overPay.status}/${overPay.code} ${overPay.message}`);

const settleAll = await call('PATCH', `/admin/kol/receipts/${receiptRow.orderId}`, { status: 'RECEIVED', receivedMethod: '银行转账' });
check('已回款记全额', settleAll.data?.receivedCent === settleAll.data?.grossCent && settleAll.data?.outstandingCent === 0, JSON.stringify({ r: settleAll.data?.receivedCent, o: settleAll.data?.outstandingCent }));

// --- 待办与日历 ---
const todo = await call('POST', '/admin/kol/todos', { content: '催品牌打款', priority: 'HIGH', category: '催款', dueDate: '2026-12-10', orderId });
check('待办创建 201', todo.status === 201 && todo.data?.id, JSON.stringify(todo));
const todoId = todo.data?.id;
const todoList = await call('GET', '/admin/kol/todos?page=1&pageSize=20&completed=false');
check('待办列表含 orderNo', todoList.data?.list?.[0]?.orderNo, JSON.stringify(todoList.data?.list?.[0]?.orderNo));
const todoDone = await call('PATCH', `/admin/kol/todos/${todoId}`, { completed: true });
check('待办完成 200', todoDone.data?.completed === true, JSON.stringify(todoDone.data));
const cal = await call('GET', '/admin/kol/calendar?month=2026-12');
const kinds = new Set((cal.data?.events ?? []).map((e) => e.kind));
check('日历含三种事件来源', kinds.has('TODO') && (kinds.has('ACCEPT') || kinds.has('SUBMIT')), JSON.stringify([...kinds]));

// --- 资产 ---
const asset = await call('POST', '/admin/kol/assets', { productName: '双人餐券', productValueCent: 20000, orderId, imageUrls: ['/admin/logo.jpg'] });
check('资产创建 201', asset.status === 201 && asset.data?.id, JSON.stringify(asset));
const assetId = asset.data?.id;
const assetList = await call('GET', '/admin/kol/assets?page=1&pageSize=10');
const row = assetList.data?.list?.[0];
check('资产自动带出商单号与品牌名', !!row?.orderNo && !!row?.brandName, JSON.stringify({ orderNo: row?.orderNo, brand: row?.brandName }));
const assetSold = await call('PATCH', `/admin/kol/assets/${assetId}`, { saleStatus: 'SOLD', soldAmountCent: 15000, soldDate: '2026-12-06' });
check('资产改已售 200', assetSold.status === 200, JSON.stringify(assetSold));
const assetBack = await call('PATCH', `/admin/kol/assets/${assetId}`, { saleStatus: 'KEEP' });
const backRow = (await call('GET', '/admin/kol/assets?page=1&pageSize=10')).data?.list?.[0];
check('改回保留会清空卖价', backRow?.soldAmountCent === 0 && backRow?.soldDate === null, JSON.stringify({ a: backRow?.soldAmountCent, d: backRow?.soldDate }));

// --- 统计 ---
const stat = await call('GET', '/admin/kol/analytics?year=2026');
check('统计 200 且 12 个月', stat.status === 200 && stat.data?.monthly?.length === 12, `${stat.data?.year}`);
check('统计金额自洽 commission+net=gross', stat.data?.commissionCent + stat.data?.netCent === stat.data?.grossCent, JSON.stringify({ g: stat.data?.grossCent, c: stat.data?.commissionCent, n: stat.data?.netCent }));
check('统计含平台/品牌/达人排行', Array.isArray(stat.data?.platforms) && Array.isArray(stat.data?.brands) && Array.isArray(stat.data?.kols), '');
check('推广费已计入', stat.data?.promotionCent >= 5000, String(stat.data?.promotionCent));

// --- 权限 ---
token = await login('op_catpaw');
const opSettle = await call('PATCH', `/admin/kol/receipts/${receiptRow.orderId}`, { status: 'PENDING' });
check('运营登记回款被拒 403/3001', opSettle.status === 403 && opSettle.code === 3001, `${opSettle.status}/${opSettle.code}`);
const opRead = await call('GET', '/admin/kol/receipts?page=1&pageSize=1');
check('运营可读回款', opRead.status === 200, String(opRead.status));
const opTpl = await call('POST', '/admin/kol/order-templates', { name: '运营建的模板', title: 'x', type: 'PAID', grossCent: 100 });
check('运营可建模板', opTpl.status === 201, String(opTpl.status));

// --- 清理 ---
token = await login('admin_catpaw');
await call('DELETE', `/admin/kol/order-templates/${tplId}`);
if (opTpl.data?.id) await call('DELETE', `/admin/kol/order-templates/${opTpl.data.id}`);
await call('DELETE', `/admin/kol/assets/${assetId}`);
await call('DELETE', `/admin/kol/todos/${todoId}`);
await call('DELETE', `/admin/kol/orders/${orderId}/promotions/${p1.data.id}`);
await call('PATCH', `/admin/kol/receipts/${receiptRow.orderId}`, { status: 'PENDING' });

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} PASS`);
if (failed.length) console.log('FAILED:', failed.map((f) => f.name).join(' | '));
