import { Chess } from 'https://cdn.jsdelivr.net/npm/chess.js@1.4.0/+esm';

const $ = id => document.getElementById(id);
const API = 'https://chessking-v8-server.onrender.com';

const LEVELS = [
  { n: 'Lv1 Beginner', reward: 5, time: 60, depth: 1 },
  { n: 'Lv2 Attacker', reward: 15, time: 45, depth: 2 },
  { n: 'Lv3 Defender', reward: 30, time: 30, depth: 3 },
  { n: 'Lv4 Tactician', reward: 60, time: 20, depth: 3 },
  { n: 'Lv5 Grandmaster', reward: 120, time: 10, depth: 4 }
];

const GLYPH = {
  wk: '♔', wq: '♕', wr: '♖', wb: '♗', wn: '♘', wp: '♙',
  bk: '♚', bq: '♛', br: '♜', bb: '♝', bn: '♞', bp: '♟'
};

const PIECE_PATH = 'assets/pieces/';

let game = new Chess();
let level = 1;
let selected = null;
let legalTargets = [];
let lastMove = null;

let myToken = 0;
let unlocked = 1;

let timeLeft = LEVELS[0].time;
let timerInterval = null;
let fwTimer = null;
let botTimer = null;

let soundOn = localStorage.getItem('ck_sound') !== 'off';
let audioCtx = null;
let thinking = false;
let pendingPromotion = null;
let timeoutExtra = false;
let gameOver = false;
let gameStarted = false;
let rewardPaid = false;

let telegramReady = false;
let profileLoaded = false;
let isAdmin = false;
let startingGame = false;
let sessionId = null;
let moveLog = [];
let finishPending = false;

const tg = window.Telegram?.WebApp;

function setMessage(message) {
  $('turn').textContent = message;
}

async function apiRequest(endpoint, method = 'GET', body = null) {
  if (!tg?.initData) {
    throw new Error('Please open ChessKing from Telegram.');
  }

  const options = {
    method,
    headers: {
      'X-Telegram-Init-Data': tg.initData
    }
  };

  if (body !== null) {
    options.headers['Content-Type'] = 'application/json';
    options.body = JSON.stringify(body);
  }

  const response = await fetch(API + endpoint, options);
  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    throw new Error(data.error || 'Server request failed');
  }

  return data;
}

async function loadProfile() {
  profileLoaded = false;
  setMessage('Connecting to ChessKing Server...');

  if (!tg?.initData) {
    setMessage('⚠️ Please open the game inside Telegram.');
    $('playerStatus').textContent = 'Telegram required';
    return false;
  }

  try {
    const profile = await apiRequest('/api/profile');

    if (!profile.legacyImported) {
      const oldToken = Math.max(
        0,
        Math.min(5, readInt('ck_token', 0))
      );

      const imported = await apiRequest(
        '/api/profile/import-legacy',
        'POST',
        { legacyToken: oldToken }
      );

      myToken = imported.token;
    } else {
      myToken = profile.token;
    }

    const refreshed = await apiRequest('/api/profile');
// CHECK CHESSKING ADMIN
isAdmin = false;

try {
  const adminResult = await apiRequest('/api/admin/check');
  isAdmin = adminResult.isAdmin === true;
} catch (error) {
  console.log('Regular player account');
}
    myToken = Number(refreshed.token) || 0;
    unlocked = Math.min(
      5,
      Math.max(1, Number(refreshed.unlocked) || 1)
    );

    localStorage.setItem('ck_token', String(myToken));
    localStorage.setItem('ck_unlock', String(unlocked));

    profileLoaded = true;
    telegramReady = true;

    renderLevels();
    render();

    $('playerStatus').textContent =
    'Welcome ' + (refreshed.firstName || 'Player') +
(isAdmin ? ' 👑 ADMIN VERIFIED' : '');
if (isAdmin) {
  loadAdminStats();
}
    setMessage('✅ Account connected. Press START GAME.');

    return true;
  } catch (error) {
    console.error('Profile error:', error);
    setMessage('⚠️ ' + error.message);
    $('playerStatus').textContent = 'Connection failed';
    return false;
  }
}

function readInt(key, fallback) {
  const value = parseInt(localStorage.getItem(key) || '', 10);
  return Number.isFinite(value) ? value : fallback;
}
async function loadAdminStats() {
  if (!isAdmin) return;

  const section = $('adminSection');
  if (section) section.style.display = 'block';

  try {
    const stats = await apiRequest('/api/admin/stats');

    $('adminTotalPlayers').textContent = stats.total_players ?? 0;
    $('adminNewPlayers').textContent =
  stats.new_players_today ?? '0';
    $('adminActivePlayers').textContent = stats.active_players_today ?? 0;

    $('adminMessage').textContent = '✅ Statistics updated';
  } catch (error) {
    console.error('Admin stats error:', error);
    $('adminMessage').textContent = '⚠️ ' + error.message;
  }
}
async function loadAdminRedemptions() {
  if (!isAdmin) return;

  const list = $('adminRedemptionsList');
  const message = $('adminRedemptionMessage');

  if (!list) return;

  list.textContent = '⏳ Loading orders...';

  try {
    const result = await apiRequest(
  '/api/admin/redemptions?t=' + Date.now()
    );

    list.innerHTML = '';

    const orders = result.orders || [];

    if (message) {
      message.textContent =
        '📋 Total orders: ' + orders.length;
    }

    if (orders.length === 0) {
      list.textContent = 'No redemption orders.';
      return;
    }

    orders.forEach(order => {
      const item = document.createElement('div');

      item.style.cssText =
        'padding:12px;margin:10px 0;' +
        'background:#1a2038;' +
        'border:1px solid #f5c451;' +
        'border-radius:10px;';

      const title = document.createElement('strong');

      title.style.color = '#f5c451';

      title.textContent =
        (order.first_name || 'Player') +
        ' - ' +
        (order.reward_name || 'Reward');

      const detail = document.createElement('p');

      detail.textContent =
        'Order #' + order.id +
        ' | ' + order.cost + ' Token';

      const status = document.createElement('p');

      status.style.marginTop = '8px';

      if (order.status === 'approved') {
  status.textContent = '✅ APPROVED';
  status.style.color = '#31c48d';
} else if (order.status === 'rejected') {
  status.textContent = '❌ REJECTED';
  status.style.color = '#f05252';
} else if (order.status === 'pending') {
  status.textContent = '⏳ PENDING';
  status.style.color = '#f5c451';
} else if (order.status === 'shipped') {
  status.textContent = '🚚 SHIPPED - ĐÃ GỬI HÀNG';
  status.style.color = '#60a5fa';
} else if (order.status === 'completed') {
  status.textContent = '📦 RECEIVED - ĐÃ NHẬN QUÀ';
  status.style.color = '#31c48d';
} else if (order.status === 'cancelled') {
  status.textContent = '❌ CANCELLED - ĐÃ HỦY';
  status.style.color = '#f05252';
} else {
  status.textContent = order.status;
}

      item.append(title, detail, status);
const shippingInfo = document.createElement('div');

shippingInfo.style.cssText =
  'margin-top:10px;padding:10px;' +
  'background:#252e4c;border-radius:8px;' +
  'color:#ffffff;font-size:14px;' +
  'white-space:pre-wrap;overflow-wrap:anywhere;';

shippingInfo.textContent =
  '📦 THÔNG TIN NHẬN HÀNG\n' +
  '👤 Họ tên: ' +
  (order.recipient_name || 'Chưa có') + '\n' +
  '📞 SĐT: ' +
  (order.recipient_phone || 'Chưa có') + '\n' +
  '📍 Địa chỉ: ' +
  (order.recipient_address || 'Chưa có');

item.appendChild(shippingInfo);
      if (order.status === 'shipped' || order.status === 'completed') {
  const deliveryInfo = document.createElement('div');

  deliveryInfo.style.cssText =
    'margin-top:10px;padding:12px;' +
    'background:#252e4c;border-radius:8px;' +
    'color:#ffffff;font-size:14px;' +
    'white-space:pre-wrap;overflow-wrap:anywhere;';

  deliveryInfo.textContent =
    '🚚 THÔNG TIN VẬN CHUYỂN\n\n' +
    '🚛 Đơn vị: ' +
    (order.shipping_carrier || 'Chưa có') + '\n' +
    '🔎 Mã vận đơn: ' +
    (order.tracking_number || 'Chưa có') + '\n' +
    '📅 Ngày gửi: ' +
    (order.shipped_at
      ? new Date(order.shipped_at).toLocaleString('vi-VN')
      : 'Chưa có') + '\n\n' +
    (order.status === 'completed'
      ? '✅ Người chơi đã nhận quà'
      : '⏳ Chờ người chơi xác nhận nhận quà');

  item.appendChild(deliveryInfo);
}
      if (order.status === 'pending') {

        const approveBtn =
          document.createElement('button');

        approveBtn.textContent = '✓ APPROVE';

        approveBtn.style.cssText =
          'background:#16803d;color:white;' +
          'padding:10px;margin:8px 5px;' +
          'border-radius:8px;';

        const rejectBtn =
          document.createElement('button');

        rejectBtn.textContent = '✕ REJECT';

        rejectBtn.style.cssText =
          'background:#b91c1c;color:white;' +
          'padding:10px;margin:8px 5px;' +
          'border-radius:8px;';

        async function processDecision(decision) {

          const confirmed = window.confirm(
            decision === 'approved'
              ? 'Approve this order?'
              : 'Reject this order and refund Token?'
          );

          if (!confirmed) return;

          approveBtn.disabled = true;
          rejectBtn.disabled = true;

          try {
            const result = await apiRequest(
              '/api/admin/redemptions/' +
              order.id + '/decision',
              'POST',
              { decision: decision }
            );

            alert(
              result.message || 'Order processed'
            );

            await loadAdminRedemptions();

          } catch (error) {

            alert('Error: ' + error.message);

            approveBtn.disabled = false;
            rejectBtn.disabled = false;
          }
        }

        approveBtn.addEventListener('click', () => {
          processDecision('approved');
        });

        rejectBtn.addEventListener('click', () => {
          processDecision('rejected');
        });

        item.append(approveBtn, rejectBtn);
      }
if (order.status === 'approved') {
  const shipBtn = document.createElement('button');

shipBtn.textContent = '🚚 XÁC NHẬN GỬI HÀNG';

shipBtn.style.cssText =
  'width:100%;margin-top:12px;padding:12px;' +
  'background:#16803d;color:white;' +
  'border:none;border-radius:10px;font-weight:bold;';

shipBtn.addEventListener('click', async () => {
  const carrier = window.prompt('Nhập đơn vị vận chuyển:');

  if (!carrier?.trim()) return;

  const tracking = window.prompt('Nhập mã vận đơn:');

  if (!tracking?.trim()) return;

  if (!window.confirm('Xác nhận đơn hàng đã được gửi?')) return;

  shipBtn.disabled = true;

  try {
    const result = await apiRequest(
      '/api/admin/redemptions/' + order.id + '/ship',
      'POST',
      {
        shippingCarrier: carrier.trim(),
        trackingNumber: tracking.trim()
      }
    );

    if (result.success === false) {
      throw new Error(result.error || 'Gửi hàng thất bại');
    }

    alert(result.message || 'Đã xác nhận gửi hàng!');
    await loadAdminRedemptions();

  } catch (error) {
    alert('⚠️ ' + error.message);
  } finally {
    shipBtn.disabled = false;
  }
});

item.appendChild(shipBtn);
  const cancelBtn = document.createElement('button');

  cancelBtn.textContent = '❌ CANCEL ORDER';

  cancelBtn.style.cssText =
    'width:100%;margin-top:12px;padding:12px;' +
    'background:#f05252;color:white;' +
    'border:none;border-radius:10px;font-weight:bold;';

  cancelBtn.addEventListener('click', async () => {
    const confirmed = window.confirm(
      'Xác nhận đơn chưa giao quà và muốn hủy, hoàn lại ' +
      order.cost + ' Token cho người chơi?'
    );

    if (!confirmed) return;

    cancelBtn.disabled = true;

    try {
      const result = await apiRequest(
        '/api/admin/redemptions/' +
        order.id + '/cancel',
        'POST',
        {}
      );

      alert(result.message || 'Đã hủy đơn hàng');

      await loadAdminRedemptions();

    } catch (error) {
      alert('Lỗi: ' + error.message);
      cancelBtn.disabled = false;
    }
  });

  item.appendChild(cancelBtn);
}
      list.appendChild(item);
    });

  } catch (error) {
    console.error('Load redemptions error:', error);
    list.textContent = '⚠️ ' + error.message;
  }
}
async function loadRewards() {
  const list = $('rewardShopList');
  const message = $('rewardShopMessage');

  if (!list || !message) return;

  message.textContent = '⏳ Loading rewards...';
  list.innerHTML = '';

  try {
    const result = await apiRequest('/api/rewards');

    const rewards = Array.isArray(result)
      ? result
      : result.rewards;

    if (!Array.isArray(rewards)) {
      throw new Error('Invalid reward data');
    }

    if (rewards.length === 0) {
      message.textContent = 'No rewards available.';
      return;
    }

    message.textContent = '🎁 Available rewards';

    rewards.forEach(reward => {
      const item = document.createElement('div');

      item.style.cssText =
        'padding:12px;margin:10px 0;' +
        'background:#252e4c;' +
        'border:1px solid #f5c451;' +
        'border-radius:10px;';

      const name = document.createElement('h3');
      name.textContent = reward.name;
      name.style.color = '#f5c451';

      const description = document.createElement('p');
      description.textContent = reward.description || '';

      const price = document.createElement('p');
      price.textContent = reward.cost + ' Token';

      item.append(name, description, price);
      const redeemBtn = document.createElement('button');

redeemBtn.type = 'button';
redeemBtn.textContent = '🎁 REDEEM';

redeemBtn.style.cssText =
  'width:100%;' +
  'padding:12px;' +
  'margin-top:12px;' +
  'background:#f5c451;' +
  'color:#101426;' +
  'border:0;' +
  'border-radius:8px;' +
  'font-weight:bold;' +
  'font-size:15px;';

redeemBtn.disabled = false;

redeemBtn.addEventListener('click', () => {
  redeemReward(reward);
});

item.appendChild(redeemBtn);
      list.appendChild(item);
    });

  } catch (error) {
    message.textContent = '⚠️ ' + error.message;
  }
}
let redemptionBusy = false;

async function redeemReward(reward) {
  if (redemptionBusy) return;

  const recipientName = window.prompt(
    'Nhập họ và tên người nhận:'
  );
  if (!recipientName?.trim()) return;

  const recipientPhone = window.prompt(
    'Nhập số điện thoại nhận hàng:'
  );
  if (!recipientPhone?.trim()) return;

  const shippingAddress = window.prompt(
    'Nhập địa chỉ nhận hàng đầy đủ:'
  );
  if (!shippingAddress?.trim()) return;

  const confirmed = window.confirm(
    'Đổi ' + reward.name +
    ' với ' + reward.cost + ' Token?\n\n' +
    'Người nhận: ' + recipientName + '\n' +
    'Điện thoại: ' + recipientPhone + '\n' +
    'Địa chỉ: ' + shippingAddress
  );

  if (!confirmed) return;

  redemptionBusy = true;

  try {
    const result = await apiRequest(
      '/api/redemptions',
      'POST',
      {
        rewardId: reward.id,
        note: '',
        recipientName: recipientName.trim(),
        recipientPhone: recipientPhone.trim(),
        shippingAddress: shippingAddress.trim()
      }
    );

    if (result.success === false) {
      throw new Error(result.error || 'Redemption failed');
    }

    alert('Đã gửi yêu cầu đổi quà! Chờ Admin duyệt.');

    await loadProfile();
    await loadRewards();

  } catch (error) {
    alert('⚠️ ' + error.message);

  } finally {
    redemptionBusy = false;
  }
}
async function loadMyOrders() {
  const list = $('myOrdersList');
  const message = $('myOrdersMessage');

  if (!list || !message) return;

  message.textContent = '⏳ Loading orders...';
  list.innerHTML = '';

  try {
    const result = await apiRequest(
      '/api/redemptions/mine'
    );

    const orders = result.orders || [];

    if (orders.length === 0) {
      message.textContent = 'No redemption orders yet.';
      return;
    }

    message.textContent = '📋 Your redemption history';

    orders.forEach(order => {
      const item = document.createElement('div');

      item.style.cssText =
        'padding:12px;margin:10px 0;' +
        'background:#252e4c;' +
        'border:1px solid #f5c451;' +
        'border-radius:10px;';

      const name = document.createElement('strong');

      name.textContent =
        order.reward_name ||
        order.reward_name_snapshot ||
        'Reward';

      name.style.color = '#f5c451';

      const detail = document.createElement('p');

      detail.textContent =
        'Order #' + order.id +
        ' | ' + order.cost + ' Token';

      const status = document.createElement('p');

      if (order.status === 'approved') {
  status.textContent = '✅ APPROVED - ĐÃ DUYỆT';
  status.style.color = '#31c48d';
} else if (order.status === 'rejected') {
  status.textContent = '❌ REJECTED - TỪ CHỐI';
  status.style.color = '#f05252';
} else if (order.status === 'pending') {
  status.textContent = '⏳ PENDING - CHỜ DUYỆT';
  status.style.color = '#f5c451';
} else if (order.status === 'shipped') {
  status.textContent = '🚚 SHIPPED - ĐÃ GỬI HÀNG';
  status.style.color = '#60a5fa';
} else if (order.status === 'received') {
  status.textContent = '📦 RECEIVED - ĐÃ NHẬN QUÀ';
  status.style.color = '#31c48d';
} else if (order.status === 'cancelled') {
  status.textContent = '❌ CANCELLED - ĐÃ HỦY';
  status.style.color = '#f05252';
} else {
  status.textContent = order.status || 'Unknown';
}

      item.append(name, detail, status);
      if (order.status === 'shipped' || order.status === 'received') {
  const deliveryInfo = document.createElement('div');

  deliveryInfo.style.cssText =
    'margin-top:10px;padding:12px;' +
    'background:#1a2038;border-radius:8px;' +
    'color:#ffffff;font-size:14px;' +
    'white-space:pre-wrap;overflow-wrap:anywhere;';

  deliveryInfo.textContent =
    '🚚 THÔNG TIN VẬN CHUYỂN\n\n' +
    '🚛 Đơn vị: ' +
    (order.shipping_carrier || 'Chưa có') + '\n' +
    '🔎 Mã vận đơn: ' +
    (order.tracking_number || 'Chưa có') + '\n' +
    '📅 Ngày gửi: ' +
    (order.shipped_at
      ? new Date(order.shipped_at).toLocaleString('vi-VN')
      : 'Chưa có');

  item.appendChild(deliveryInfo);
}
      if (order.status === 'shipped') {
  const receiveBtn = document.createElement('button');

  receiveBtn.textContent = '✅ XÁC NHẬN ĐÃ NHẬN QUÀ';

  receiveBtn.style.cssText =
    'width:100%;margin-top:12px;padding:14px;' +
    'background:#31c48d;color:#ffffff;' +
    'border:none;border-radius:8px;font-weight:bold;';

  receiveBtn.onclick = async () => {
    if (!window.confirm('Bạn đã nhận được quà chưa?')) return;

    receiveBtn.disabled = true;

    try {
      await apiRequest(
        '/api/redemptions/' + order.id + '/receive',
        'POST',
        {}
      );

      alert('✅ Xác nhận nhận quà thành công!');

      await loadMyOrders();

    } catch (error) {
      alert('⚠️ ' + error.message);
      receiveBtn.disabled = false;
    }
  };

  item.appendChild(receiveBtn);
}

list.appendChild(item);
    });

  } catch (error) {
    message.textContent = '⚠️ ' + error.message;
  }
}
async function loadAdminRewards() {
  if (!isAdmin) return;

  const list = $('adminRewardsList');
  const message = $('adminRewardsMessage');

  if (!list || !message) return;

  message.textContent = '⏳ Loading rewards...';
  list.innerHTML = '';

  try {
    const result = await apiRequest(
      '/api/admin/rewards'
    );

    const rewards = result.rewards;

    if (!Array.isArray(rewards)) {
      throw new Error('Invalid reward list');
    }

    if (rewards.length === 0) {
      message.textContent = 'No rewards found.';
      return;
    }

    message.textContent =
      '🎁 Total rewards: ' + rewards.length;

    rewards.forEach(reward => {
      const item = document.createElement('div');

      item.style.cssText =
        'padding:12px;margin:10px 0;' +
        'background:#1a2038;' +
        'border:1px solid #f5c451;' +
        'border-radius:10px;';

      const name = document.createElement('h4');
      name.textContent = reward.name;
      name.style.color = '#f5c451';

      const description = document.createElement('p');
      description.textContent = reward.description || '';

      const price = document.createElement('p');
      price.textContent = reward.cost + ' Token';

      const status = document.createElement('p');

      status.textContent = reward.active
        ? '🟢 ACTIVE'
        : '🔴 DISABLED';

      status.style.color = reward.active
        ? '#31c48d'
        : '#f05252';

      item.append(name, description, price, status);
const editBtn = document.createElement('button');

editBtn.type = 'button';
editBtn.textContent = '✏️ EDIT REWARD';

editBtn.style.cssText =
  'width:100%;' +
  'padding:12px;' +
  'margin-top:10px;' +
  'background:#f5c451;' +
  'color:#101426;' +
  'border:0;' +
  'border-radius:8px;' +
  'font-weight:bold;';

editBtn.addEventListener('click', () => {
  editReward(reward);
});

item.appendChild(editBtn);
const toggleBtn = document.createElement('button');

toggleBtn.type = 'button';

toggleBtn.textContent = reward.active
  ? '🔴 DISABLE REWARD'
  : '🟢 ENABLE REWARD';

toggleBtn.style.cssText =
  'width:100%;' +
  'padding:12px;' +
  'margin-top:10px;' +
  'background:' +
  (reward.active ? '#b91c1c' : '#16803d') + ';' +
  'color:white;' +
  'border:0;' +
  'border-radius:8px;' +
  'font-weight:bold;';

toggleBtn.addEventListener('click', () => {
  toggleReward(reward);
});

item.appendChild(toggleBtn);
      list.appendChild(item);
    });

  } catch (error) {
    message.textContent = '⚠️ ' + error.message;
  }
}
async function toggleReward(reward) {
  if (!isAdmin) return;

  const active = !reward.active;

  const confirmed = window.confirm(
    active
      ? 'Bật lại quà tặng ' + reward.name + '?'
      : 'Tạm ngừng đổi quà ' + reward.name + '?'
  );

  if (!confirmed) return;

  try {
    await apiRequest(
      '/api/admin/rewards/' + reward.id + '/update',
      'POST',
      {
        name: reward.name,
        description: reward.description || '',
        cost: Number(reward.cost),
        active: active
      }
    );

    alert(
      active
        ? '✅ Đã bật quà tặng!'
        : '✅ Đã tắt quà tặng!'
    );

    await loadAdminRewards();
    await loadRewards();

  } catch (error) {
    alert('⚠️ ' + error.message);
  }
}
async function editReward(reward) {
  if (!isAdmin) return;

  const name = window.prompt(
    'Tên quà tặng:',
    reward.name
  );
  if (name === null) return;

  const description = window.prompt(
    'Mô tả quà tặng:',
    reward.description || ''
  );
  if (description === null) return;

  const costInput = window.prompt(
    'Giá Token:',
    String(reward.cost)
  );
  if (costInput === null) return;

  const cost = Number(costInput);

  if (
    !name.trim() ||
    name.trim().length > 100 ||
    description.length > 500 ||
    !Number.isInteger(cost) ||
    cost < 1 ||
    cost > 1000000
  ) {
    alert('Thông tin quà tặng không hợp lệ!');
    return;
  }

  try {
    await apiRequest(
      '/api/admin/rewards/' + reward.id + '/update',
      'POST',
      {
        name: name.trim(),
        description: description.trim(),
        cost: cost,
        active: reward.active === true
      }
    );

    alert('✅ Cập nhật quà tặng thành công!');

    await loadAdminRewards();
    await loadRewards();

  } catch (error) {
    alert('⚠️ ' + error.message);
  }
}
async function addNewReward() {
  if (!isAdmin) return;

  const code = window.prompt(
    'Mã quà tặng (ví dụ: chess_board):'
  );
  if (code === null) return;

  const name = window.prompt(
    'Tên quà tặng:'
  );
  if (name === null) return;

  const description = window.prompt(
    'Mô tả quà tặng:'
  );
  if (description === null) return;

  const costInput = window.prompt(
    'Giá Token:'
  );
  if (costInput === null) return;

  const cost = Number(costInput);

  if (
    !/^[a-z0-9_-]{2,50}$/.test(code.trim()) ||
    !name.trim() ||
    name.trim().length > 100 ||
    description.trim().length > 500 ||
    !Number.isInteger(cost) ||
    cost < 1 ||
    cost > 1000000
  ) {
    alert('⚠️ Thông tin quà tặng không hợp lệ');
    return;
  }

  const confirmed = window.confirm(
    'Thêm quà: ' + name.trim() +
    '\nGiá: ' + cost + ' Token?'
  );

  if (!confirmed) return;

  try {
    const result = await apiRequest(
      '/api/admin/rewards',
      'POST',
      {
        code: code.trim(),
        name: name.trim(),
        description: description.trim(),
        cost: cost,
        active: true
      }
    );

    if (result.success === false) {
      throw new Error(
        result.error || 'Không thể thêm quà'
      );
    }

    alert('✅ Thêm quà tặng thành công!');

    await loadAdminRewards();
    await loadRewards();

  } catch (error) {
    alert('⚠️ ' + error.message);
  }
}
function setTurn(color) {
  const fen = game.fen().split(' ');
  fen[1] = color;
  game.load(fen.join(' '));
}

function recordMove(move) {
  moveLog.push({
    from: move.from,
    to: move.to,
    ...(move.promotion ? { promotion: move.promotion } : {})
  });
}

function forceBossTurn() {
  moveLog.push({ type: 'boss_extra_turn' });
  setTurn('b');
}

function note(freq, duration = 0.1, delay = 0, type = 'sine') {
  if (!soundOn) return;

  try {
    if (!audioCtx) {
      audioCtx = new (
        window.AudioContext || window.webkitAudioContext
      )();
    }

    if (audioCtx.state === 'suspended') audioCtx.resume();

    const oscillator = audioCtx.createOscillator();
    const gain = audioCtx.createGain();

    oscillator.type = type;
    oscillator.frequency.value = freq;

    gain.gain.setValueAtTime(0.12, audioCtx.currentTime + delay);
    gain.gain.exponentialRampToValueAtTime(
      0.001,
      audioCtx.currentTime + delay + duration
    );

    oscillator.connect(gain);
    gain.connect(audioCtx.destination);

    oscillator.start(audioCtx.currentTime + delay);
    oscillator.stop(audioCtx.currentTime + delay + duration);
  } catch (error) {
    console.warn('Sound unavailable:', error);
  }
}

function toggleSound() {
  soundOn = !soundOn;
  localStorage.setItem('ck_sound', soundOn ? 'on' : 'off');

  $('soundBtn').textContent = soundOn
    ? '🔊 Sound: On'
    : '🔇 Sound: Off';

  if (soundOn) note(523, 0.2);
}

function stopTimer() {
  if (timerInterval) {
    clearInterval(timerInterval);
    timerInterval = null;
  }
}

function updateTimer() {
  $('timer').textContent = timeLeft + 's';
  $('timer').className = timeLeft <= 10 ? 'danger' : '';

  $('timerLabel').textContent =
    LEVELS[level - 1].n + ': ' +
    LEVELS[level - 1].time + 's / move';
}

function startTimer() {
  stopTimer();

  if (
    !gameStarted ||
    gameOver ||
    game.turn() !== 'w' ||
    thinking ||
    pendingPromotion
  ) return;

  timeLeft = LEVELS[level - 1].time;
  updateTimer();

  timerInterval = setInterval(() => {
    if (
      gameOver ||
      game.turn() !== 'w' ||
      thinking ||
      pendingPromotion
    ) {
      stopTimer();
      return;
    }

    timeLeft--;
    updateTimer();

    if (timeLeft <= 5 && timeLeft > 0) {
      note(880, 0.08);
    }

    if (timeLeft <= 0) {
      stopTimer();
      onTimeout();
    }
  }, 1000);
}

function onTimeout() {
  if (gameOver || game.turn() !== 'w') return;

  pendingPromotion = null;
  $('promotionBox').style.display = 'none';

  timeoutExtra = true;
  forceBossTurn();

  $('timer').textContent = 'TIME OUT!';
  $('timer').className = 'timeout';
  $('turn').textContent = '⏰ TIME OUT! Boss gets 2 moves!';

  note(220, 0.3, 0, 'square');

  botTimer = setTimeout(() => botMove(true), 350);
}

function renderLevels() {
  const container = $('levels');
  container.innerHTML = '';

  LEVELS.forEach((item, index) => {
    const number = index + 1;
    const button = document.createElement('button');

    button.className = 'level-btn';

    if (number === level) button.classList.add('active');
    if (number > unlocked) button.classList.add('locked');

    button.innerHTML =
      (number > unlocked ? '🔒 ' : '') +
      item.n +
      '<small>+' + item.reward + ' Token</small>';

    button.disabled = number > unlocked || (gameStarted && !gameOver);

    button.addEventListener('click', () => {
      if (number > unlocked || (gameStarted && !gameOver)) return;
      level = number;
      resetGame();
    });

    container.appendChild(button);
  });

  $('myToken').textContent = myToken;
  $('currentLevel').textContent = 'LV' + level;
  $('nextReward').textContent =
    '+' + LEVELS[level - 1].reward + ' Token';

  $('soundBtn').textContent = soundOn
    ? '🔊 Sound: On'
    : '🔇 Sound: Off';

  updateTimer();
}

function squareName(row, col) {
  return 'abcdefgh'[col] + (8 - row);
}

function render() {
  const board = $('board');
  board.innerHTML = '';
  const matrix = game.board();

  for (let row = 0; row < 8; row++) {
    for (let col = 0; col < 8; col++) {
      const square = squareName(row, col);
      const cell = document.createElement('div');

      cell.className =
        'square ' + ((row + col) % 2 === 0 ? 'light' : 'dark');

      if (selected === square) cell.classList.add('selected');

      if (
        lastMove &&
        (lastMove.from === square || lastMove.to === square)
      ) {
        cell.classList.add('last-move');
      }

      const target = legalTargets.find(move => move.to === square);
      const piece = matrix[row][col];

      if (target) {
        cell.classList.add(piece ? 'possible-capture' : 'possible-move');
      }

      if (piece) {
        const img = document.createElement('img');
        const fileKey = piece.color + '_' + piece.type;
        const glyphKey = piece.color + piece.type;

        img.className = 'piece-image';
        img.alt = glyphKey;
        img.draggable = false;
        img.src = PIECE_PATH + fileKey + '.png';

        img.style.display = 'block';
        img.style.width = '96%';
        img.style.height = '96%';
        img.style.objectFit = 'contain';
        img.style.objectPosition = 'center';
        img.style.pointerEvents = 'none';
        img.style.userSelect = 'none';
        img.style.filter = 'drop-shadow(1px 3px 3px #0009)';

        img.onerror = function () {
          const fallback = document.createElement('span');

          fallback.textContent = GLYPH[glyphKey];
          fallback.style.display = 'flex';
          fallback.style.width = '100%';
          fallback.style.height = '100%';
          fallback.style.alignItems = 'center';
          fallback.style.justifyContent = 'center';
          fallback.style.fontSize = 'clamp(27px, 9vw, 48px)';
          fallback.style.lineHeight = '1';
          fallback.style.pointerEvents = 'none';
          fallback.style.textShadow = '0 3px 4px #0009';

          cell.replaceChild(fallback, img);
        };

        cell.appendChild(img);
      }

      cell.addEventListener('click', () => clickSquare(square));
      board.appendChild(cell);
    }
  }

  updateMoveStatus();

  if (gameOver) return;

  if (!gameStarted) {
    $('turn').textContent = profileLoaded
      ? 'Press START GAME to play'
      : 'Connecting to Server...';
  } else if (thinking) {
    $('turn').textContent = '👹 Boss is thinking...';
  } else if (pendingPromotion) {
    $('turn').textContent = 'Choose a promotion piece';
  } else if (game.turn() === 'w') {
    $('turn').textContent = game.isCheck()
      ? '⚠️ Your King is in check!'
      : 'Your turn (White) · ' + LEVELS[level - 1].n;
  } else {
    $('turn').textContent = 'Boss turn (Black)';
  }
}

function updateMoveStatus() {
  $('moveStatus').textContent = 'Moves: ' + game.history().length;
}

function clickSquare(square) {
  if (
    !gameStarted ||
    gameOver ||
    thinking ||
    pendingPromotion ||
    game.turn() !== 'w'
  ) return;

  const piece = game.get(square);

  if (selected) {
    const moves = legalTargets.filter(move => move.to === square);

    if (moves.length) {
      const promotion = moves.find(move => move.promotion);

      if (promotion) {
        pendingPromotion = { from: selected, to: square };
        selected = null;
        legalTargets = [];
        stopTimer();

        $('promotionBox').style.display = 'flex';
        render();
        return;
      }

      makePlayerMove(selected, square);
      return;
    }
  }

  if (piece && piece.color === 'w') {
    selected = square;
    legalTargets = game.moves({ square, verbose: true });
  } else {
    selected = null;
    legalTargets = [];
  }

  render();
}

function choosePromotion(type) {
  if (!pendingPromotion || gameOver || thinking || game.turn() !== 'w') {
    return;
  }

  type = String(type || '').toLowerCase();
  if (!['q', 'r', 'b', 'n'].includes(type)) return;

  const from = pendingPromotion.from;
  const to = pendingPromotion.to;

  const legalMove = game.moves({
    square: from,
    verbose: true
  }).find(move => move.to === to && move.promotion === type);

  if (!legalMove) {
    console.error('Selected promotion is not legal:', from, to, type);
    return;
  }

  pendingPromotion = null;
  $('promotionBox').style.display = 'none';

  makePlayerMove(from, to, type);
}

function makePlayerMove(from, to, promotion) {
  try {
    const move = game.move({
      from,
      to,
      ...(promotion ? { promotion } : {})
    });

    if (!move) return;

    recordMove(move);
    lastMove = move;

    selected = null;
    legalTargets = [];
    pendingPromotion = null;

    $('promotionBox').style.display = 'none';

    note(move.captured ? 620 : 440, 0.09);
    stopTimer();

    if (checkGameEnd()) return;

    render();

    botTimer = setTimeout(() => botMove(false), 250);
  } catch (error) {
    console.error('Player move error:', error);
  }
}

function pieceValue(piece) {
  return ({
    p: 100,
    n: 320,
    b: 335,
    r: 500,
    q: 900,
    k: 20000
  })[piece.type] || 0;
}

function evaluate(position) {
  if (position.isCheckmate()) {
    return position.turn() === 'b' ? -100000 : 100000;
  }

  if (position.isDraw()) return 0;

  let score = 0;
  const board = position.board();

  for (let row = 0; row < 8; row++) {
    for (let col = 0; col < 8; col++) {
      const piece = board[row][col];
      if (!piece) continue;

      let value = pieceValue(piece);

      const center =
        3.5 -
        (Math.abs(3.5 - row) + Math.abs(3.5 - col)) / 2;

      if (piece.type === 'n' || piece.type === 'b') {
        value += center * (piece.type === 'n' ? 12 : 7);
      }

      if (piece.type === 'p') {
        value += (piece.color === 'b' ? row : 7 - row) * 7;
        if (col >= 2 && col <= 5) value += 8;
      }

      if (piece.type === 'q') value += center * 2;

      score += piece.color === 'b' ? value : -value;
    }
  }

  if (position.isCheck()) {
    score += position.turn() === 'w' ? 45 : -45;
  }

  return score;
}

function moveOrder(position, moves) {
  return moves.sort((a, b) => {
    const score = move => {
      let value = 0;

      if (move.captured) {
        value +=
          10 * pieceValue({ type: move.captured }) -
          pieceValue({ type: move.piece });
      }

      if (move.promotion) value += 800;
      if (move.san.includes('+')) value += 35;
      if (move.san.includes('#')) value += 100000;

      return value;
    };

    return score(b) - score(a);
  });
}

function minimax(position, depth, alpha, beta) {
  if (depth === 0 || position.isGameOver()) {
    return evaluate(position);
  }

  const maximizing = position.turn() === 'b';

  const moves = moveOrder(
    position,
    position.moves({ verbose: true })
  );

  if (maximizing) {
    let best = -Infinity;

    for (const move of moves) {
      position.move({
        from: move.from,
        to: move.to,
        ...(move.promotion ? { promotion: move.promotion } : {})
      });

      const score = minimax(position, depth - 1, alpha, beta);

      position.undo();

      best = Math.max(best, score);
      alpha = Math.max(alpha, best);

      if (beta <= alpha) break;
    }

    return best;
  }

  let best = Infinity;

  for (const move of moves) {
    position.move({
      from: move.from,
      to: move.to,
      ...(move.promotion ? { promotion: move.promotion } : {})
    });

    const score = minimax(position, depth - 1, alpha, beta);

    position.undo();

    best = Math.min(best, score);
    beta = Math.min(beta, best);

    if (beta <= alpha) break;
  }

  return best;
}

function chooseBotMove() {
  const moves = moveOrder(
    game,
    game.moves({ verbose: true })
  );

  if (!moves.length) return null;

  const depth = LEVELS[level - 1].depth;

  let best = -Infinity;
  let bestMoves = [];

  for (const move of moves) {
    game.move({
      from: move.from,
      to: move.to,
      ...(move.promotion ? { promotion: move.promotion } : {})
    });

    const score = minimax(
      game,
      depth - 1,
      -Infinity,
      Infinity
    );

    game.undo();

    const jitter =
      Math.random() *
      (
        level === 1 ? 100 :
        level === 2 ? 35 :
        level === 3 ? 8 :
        level === 4 ? 2 : 0.3
      );

    const total = score + jitter;

    if (total > best) {
      best = total;
      bestMoves = [move];
    } else if (Math.abs(total - best) < 0.001) {
      bestMoves.push(move);
    }
  }

  return bestMoves[
    Math.floor(Math.random() * bestMoves.length)
  ] || moves[0];
}

function botMove(extraMove = false) {
  if (gameOver || game.turn() !== 'b') return;

  thinking = true;
  stopTimer();
  render();

  botTimer = setTimeout(() => {
    if (gameOver || game.turn() !== 'b') {
      thinking = false;
      render();
      return;
    }

    const move = chooseBotMove();

    if (!move) {
      thinking = false;
      checkGameEnd();
      return;
    }

    const played = game.move({
      from: move.from,
      to: move.to,
      ...(move.promotion ? { promotion: move.promotion } : {})
    });

    if (!played) {
      thinking = false;
      render();
      return;
    }

    recordMove(played);
    lastMove = played;

    note(played.captured ? 330 : 260, 0.09);
    thinking = false;

    if (checkGameEnd()) return;

    if (extraMove && timeoutExtra) {
      timeoutExtra = false;

      forceBossTurn();
      render();

      botTimer = setTimeout(() => botMove(false), 350);
      return;
    }

    selected = null;
    legalTargets = [];

    render();
    startTimer();
  }, 150);
}

async function submitFinish() {
  if (!sessionId || rewardPaid || !finishPending) return;

  $('startBtn').disabled = true;
  $('turn').textContent = '⏳ Verifying your victory...';

  try {
    const result = await apiRequest(
      '/api/game/finish',
      'POST',
      {
        sessionId,
        moves: moveLog
      }
    );

    if (!result.success) {
      throw new Error('Server did not confirm the reward');
    }

    rewardPaid = true;
    finishPending = false;

    myToken = Number(result.token) || 0;
    unlocked = Math.min(
      5,
      Math.max(1, Number(result.unlocked) || 1)
    );

    localStorage.setItem('ck_token', String(myToken));
    localStorage.setItem('ck_unlock', String(unlocked));

    $('myToken').textContent = myToken;
    $('turn').textContent =
      '🏆 CHECKMATE! You win! +' + result.reward + ' Token';

    $('playerStatus').textContent = 'Champion!';
    $('startBtn').textContent = '▶ PLAY AGAIN';

    renderLevels();
    showFireworks();

    if (level < unlocked) {
      setTimeout(() => {
        alert(
          '🔓 UNLOCKED Lv' + unlocked + '! ' +
          LEVELS[unlocked - 1].n
        );
      }, 500);
    }
  } catch (error) {
    console.error('Token sync error:', error);

    $('turn').textContent =
      '⚠️ Token sync failed. Tap RETRY TOKEN SYNC.';

    $('startBtn').textContent = '↻ RETRY TOKEN SYNC';
    finishPending = true;
  } finally {
    $('startBtn').disabled = false;
  }
}

function checkGameEnd() {
  if (!game.isGameOver()) return false;

  gameOver = true;
  stopTimer();

  thinking = false;
  timeoutExtra = false;
  pendingPromotion = null;

  $('promotionBox').style.display = 'none';

  if (game.isCheckmate()) {
    if (game.turn() === 'b') {
      if (!rewardPaid) {
        finishPending = true;
        $('turn').textContent = '🏆 Victory! Verifying Token...';
        submitFinish();
      }

      $('playerStatus').textContent = 'Champion!';
    } else {
      $('turn').textContent = '😢 Boss wins! Checkmate.';
      $('playerStatus').textContent = 'Defeated';
      $('startBtn').textContent = '▶ PLAY AGAIN';

      note(196, 0.4);
    }
  } else if (game.isStalemate()) {
    $('turn').textContent = '🤝 Draw by stalemate.';
    $('startBtn').textContent = '▶ PLAY AGAIN';
  } else if (game.isThreefoldRepetition()) {
    $('turn').textContent = '🤝 Draw by repetition.';
    $('startBtn').textContent = '▶ PLAY AGAIN';
  } else if (game.isInsufficientMaterial()) {
    $('turn').textContent = '🤝 Draw: insufficient material.';
    $('startBtn').textContent = '▶ PLAY AGAIN';
  } else if (game.isDraw()) {
    $('turn').textContent = '🤝 Draw game.';
    $('startBtn').textContent = '▶ PLAY AGAIN';
  }

  render();
  return true;
}
function showFireworks() {
  const fireworks = $('fireworks');

  fireworks.innerHTML =
    '<div class="win-box">' +
      '<div class="big">🎉🏆🎉</div>' +
      '<div class="txt">WIN! +' +
        LEVELS[level - 1].reward + ' Token!</div>' +
      '<div class="sub">You win ' +
        LEVELS[level - 1].n + '</div>' +
    '</div>';

  fireworks.classList.add('show');

  // Không để lớp phủ chặn nút PLAY AGAIN
  fireworks.style.pointerEvents = 'none';

  const emojis = [
    '🎉', '🎊', '⭐', '✨', '🎆', '💥', '🏆', '🪙'
  ];

  if (fwTimer) clearInterval(fwTimer);

  fwTimer = setInterval(() => {
    for (let i = 0; i < 7; i++) {
      const item = document.createElement('div');

      item.className = 'confetti';
      item.textContent =
        emojis[Math.floor(Math.random() * emojis.length)];

      item.style.left = Math.random() * 100 + '%';
      item.style.animationDuration =
        (2 + Math.random() * 2) + 's';

      fireworks.appendChild(item);

      setTimeout(() => item.remove(), 4000);
    }
  }, 300);

  try {
    tg?.HapticFeedback?.notificationOccurred('success');
  } catch (error) {}

  [523, 659, 784, 1047, 784, 1047, 1319]
    .forEach((freq, index) =>
      note(freq, 0.28, index * 0.13)
    );

  // Tự đóng hiệu ứng sau 5 giây
  setTimeout(() => {
    stopFireworks();
  }, 5000);
}
function stopFireworks() {
  const fireworks = $('fireworks');

  fireworks.classList.remove('show');
  fireworks.innerHTML = '';

  if (fwTimer) {
    clearInterval(fwTimer);
    fwTimer = null;
  }
}

function resetGame() {
  stopTimer();
  stopFireworks();

  if (botTimer) {
    clearTimeout(botTimer);
    botTimer = null;
  }

  game = new Chess();

  selected = null;
  legalTargets = [];
  lastMove = null;

  thinking = false;
  gameOver = false;
  gameStarted = false;
  timeoutExtra = false;
  pendingPromotion = null;

  rewardPaid = false;
  finishPending = false;
  sessionId = null;
  moveLog = [];

  timeLeft = LEVELS[level - 1].time;

  $('promotionBox').style.display = 'none';
  $('startBtn').textContent = '▶ START GAME';
  $('startBtn').disabled = !profileLoaded;

  $('playerStatus').textContent = 'Ready';

  renderLevels();
  render();
  updateTimer();
}

async function startGame() {
  if (!profileLoaded || !telegramReady) {
    setMessage('⚠️ Telegram account is not connected.');
    return;
  }

  if (startingGame) return;

  if (finishPending) {
    await submitFinish();
    return;
  }

  if (gameStarted && !gameOver) return;

  if (gameOver) resetGame();

  startingGame = true;
  $('startBtn').disabled = true;

  try {
    const result = await apiRequest(
      '/api/game/start',
      'POST',
      { level }
    );

    if (!result.sessionId) {
      throw new Error('Server did not create game session');
    }

    sessionId = result.sessionId;
    moveLog = [];

    gameStarted = true;
    gameOver = false;

    $('startBtn').textContent = '▶ GAME STARTED';
    $('playerStatus').textContent = 'Playing';

    render();
    startTimer();
  } catch (error) {
    console.error('Start game error:', error);

    setMessage('⚠️ ' + error.message);
    $('playerStatus').textContent = 'Cannot start';
  } finally {
    startingGame = false;
    $('startBtn').disabled = false;
  }
}

function showRoadmap() {
  $('roadmapBox').classList.remove('hidden');
  $('roadmapBox').style.display = 'flex';
}

function closeRoadmap() {
  $('roadmapBox').classList.add('hidden');
}

function connectButtons() {
    $('adminAddRewardBtn')?.addEventListener(
    'click',
    addNewReward
  );
  $('adminLoadRewardsBtn')?.addEventListener(
    'click',
    loadAdminRewards
  );
  $('loadRewardsBtn')?.addEventListener(
    'click',
    loadRewards
  );
    $('loadMyOrdersBtn')?.addEventListener(
    'click',
    loadMyOrders
  );
  $('adminRefreshBtn').addEventListener('click', loadAdminStats);
    $('adminLoadRedemptionsBtn')?.addEventListener(
    'click',
    loadAdminRedemptions
  );
  $('adminDashboardBtn').addEventListener('click', () => {
  const panel = $('adminPanel');
  panel.style.display =
    panel.style.display === 'none' ? 'block' : 'none';
});
  $('startBtn').addEventListener('click', startGame);

  $('restartBtn').addEventListener('click', resetGame);
  $('soundBtn').addEventListener('click', toggleSound);
  $('roadmapBtn').addEventListener('click', showRoadmap);
  $('closeRoadmapBtn').addEventListener('click', closeRoadmap);

  $('promotionBox').addEventListener('click', event => {
    const button = event.target.closest('[data-piece]');

    if (!button || !event.currentTarget.contains(button)) return;

    choosePromotion(button.dataset.piece);
  });

  $('roadmapBox').addEventListener('click', event => {
    if (event.target === $('roadmapBox')) {
      closeRoadmap();
    }
  });
}

async function init() {
  tg?.ready();
  tg?.expand();

  connectButtons();

  $('startBtn').disabled = true;

  renderLevels();
  render();
  updateTimer();

  await loadProfile();

  $('startBtn').disabled = !profileLoaded;
}

init();
