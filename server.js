'use strict';
// ================================================================
//  POKER ONLINE - Texas Hold'em No-Limit nhiều người chơi
//  Node.js + Express + Socket.IO
// ================================================================
const express = require('express');
const http = require('http');
const path = require('path');
const crypto = require('crypto');
const { Server } = require('socket.io');

// ---------- Cấu hình (có thể chỉnh) ----------
const PORT = process.env.PORT || 3000;
const START_CHIPS = 1000;      // số chip khi vào bàn / mua thêm
const SMALL_BLIND = 10;
const BIG_BLIND = 20;
const MAX_SEATS = 8;           // tối đa 8 người / bàn
const TURN_SECONDS = 30;       // thời gian mỗi lượt
const NEXT_HAND_DELAY = +process.env.NEXT_DELAY || 6000;  // nghỉ giữa các ván (ms)

const app = express();
app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'index.html')));
const server = http.createServer(app);
const io = new Server(server);

// ================================================================
//  BỘ BÀI & ĐÁNH GIÁ BÀI
// ================================================================
const RANKS = '23456789TJQKA';
const SUITS = 'shdc';
const HAND_NAMES = ['Mậu thầu', 'Một đôi', 'Hai đôi', 'Sám cô', 'Sảnh',
  'Thùng', 'Cù lũ', 'Tứ quý', 'Thùng phá sảnh'];

function newDeck() {
  const d = [];
  for (const r of RANKS) for (const s of SUITS) d.push(r + s);
  for (let i = d.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1); // xáo bài ngẫu nhiên an toàn
    [d[i], d[j]] = [d[j], d[i]];
  }
  return d;
}

// Trả về mảng điểm [loại bài, kicker...] - so sánh từ trái sang phải
function score5(cards) {
  const vals = cards.map(c => RANKS.indexOf(c[0]) + 2).sort((a, b) => b - a);
  const flush = cards.every(c => c[1] === cards[0][1]);
  let straightHigh = 0;
  if (new Set(vals).size === 5) {
    if (vals[0] - vals[4] === 4) straightHigh = vals[0];
    else if (vals[0] === 14 && vals[1] === 5) straightHigh = 5; // A-2-3-4-5
  }
  const counts = {};
  vals.forEach(v => { counts[v] = (counts[v] || 0) + 1; });
  const groups = Object.entries(counts).map(([v, c]) => [+v, c])
    .sort((a, b) => b[1] - a[1] || b[0] - a[0]);
  const ordered = groups.map(g => g[0]);

  if (straightHigh && flush) return [8, straightHigh];
  if (groups[0][1] === 4) return [7, ...ordered];
  if (groups[0][1] === 3 && groups[1][1] === 2) return [6, ...ordered];
  if (flush) return [5, ...vals];
  if (straightHigh) return [4, straightHigh];
  if (groups[0][1] === 3) return [3, ...ordered];
  if (groups[0][1] === 2 && groups[1][1] === 2) return [2, ...ordered];
  if (groups[0][1] === 2) return [1, ...ordered];
  return [0, ...vals];
}

function compareScore(a, b) {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] || 0) - (b[i] || 0);
    if (d) return d;
  }
  return 0;
}

// Chọn 5 lá tốt nhất trong 5-7 lá
function bestHand(cards) {
  let best = null;
  const n = cards.length;
  for (let a = 0; a < n; a++) for (let b = a + 1; b < n; b++)
    for (let c = b + 1; c < n; c++) for (let d = c + 1; d < n; d++)
      for (let e = d + 1; e < n; e++) {
        const five = [cards[a], cards[b], cards[c], cards[d], cards[e]];
        const s = score5(five);
        if (!best || compareScore(s, best.score) > 0) best = { score: s, cards: five };
      }
  best.name = HAND_NAMES[best.score[0]];
  return best;
}

// ================================================================
//  PHÒNG CHƠI
// ================================================================
const rooms = new Map();

function createRoom(code) {
  return {
    code,
    seats: Array(MAX_SEATS).fill(null),
    dealer: -1,
    phase: 'waiting',        // waiting | preflop | flop | turn | river | showdown
    deck: [], board: [],
    currentBet: 0, minRaise: BIG_BLIND,
    turn: -1, needAct: new Set(),
    turnDeadline: 0, turnTotal: 0,
    timer: null, nextTimer: null,
    result: null, revealed: new Set(),
    log: [], handNo: 0, hostToken: null,
    emptySince: null,
  };
}

function addLog(room, text, name) {
  room.log.push(name ? { t: 'chat', name, text } : { t: 'sys', text });
  if (room.log.length > 80) room.log.shift();
}

function nextSeat(room, from, pred) {
  for (let i = 1; i <= MAX_SEATS; i++) {
    const s = ((from + i) % MAX_SEATS + MAX_SEATS) % MAX_SEATS;
    const p = room.seats[s];
    if (p && pred(p, s)) return s;
  }
  return -1;
}

const isLive = p => p.inHand && !p.folded;
const canAct = p => p.inHand && !p.folded && !p.allIn;
const potTotal = room => room.seats.reduce((t, p) => t + (p ? p.total : 0), 0);
const isBetting = room => ['preflop', 'flop', 'turn', 'river'].includes(room.phase);

function clearTimers(room) {
  clearTimeout(room.timer);
  clearTimeout(room.nextTimer);
}

function ensureHost(room) {
  const host = room.seats.find(p => p && p.token === room.hostToken && !p.leaving && p.connected);
  if (!host) {
    const first = room.seats.find(p => p && p.connected && !p.leaving)
      || room.seats.find(p => p && !p.leaving);
    room.hostToken = first ? first.token : null;
  }
}

function putChips(room, seat, amount) {
  const p = room.seats[seat];
  const amt = Math.max(0, Math.min(amount, p.chips));
  p.chips -= amt; p.bet += amt; p.total += amt;
  if (p.chips === 0) p.allIn = true;
  return amt;
}

// ---------- Bắt đầu ván mới ----------
function startHand(room) {
  clearTimers(room);
  const now = Date.now();
  // Dọn người đã rời hoặc mất kết nối quá 2 phút
  room.seats.forEach((p, s) => {
    if (p && (p.leaving || (!p.connected && now - p.disconnectedAt > 120000))) room.seats[s] = null;
  });
  ensureHost(room);

  room.seats.forEach(p => {
    if (!p) return;
    Object.assign(p, { cards: [], bet: 0, total: 0, folded: false, allIn: false, inHand: false, lastAction: '' });
  });
  room.board = []; room.result = null; room.revealed = new Set(); room.turn = -1;

  const players = room.seats.filter(p => p && p.connected && p.chips > 0);
  if (players.length < 2) {
    room.phase = 'waiting';
    addLog(room, 'Chờ thêm người chơi…');
    return broadcast(room);
  }
  players.forEach(p => { p.inHand = true; });
  room.handNo++;
  room.deck = newDeck();
  room.dealer = nextSeat(room, room.dealer, p => p.inHand);

  const headsUp = players.length === 2;
  const sb = headsUp ? room.dealer : nextSeat(room, room.dealer, p => p.inHand);
  const bb = nextSeat(room, sb, p => p.inHand);

  room.seats.forEach(p => { if (p && p.inHand) p.cards = [room.deck.pop(), room.deck.pop()]; });

  putChips(room, sb, SMALL_BLIND); room.seats[sb].lastAction = 'SB';
  putChips(room, bb, BIG_BLIND); room.seats[bb].lastAction = 'BB';
  room.currentBet = BIG_BLIND;
  room.minRaise = BIG_BLIND;
  room.phase = 'preflop';
  room.needAct = new Set();
  room.seats.forEach((p, s) => { if (p && canAct(p)) room.needAct.add(s); });

  addLog(room, `— Ván #${room.handNo} — Dealer: ${room.seats[room.dealer].name}`);
  advance(room, bb);
}

// ---------- Chuyển lượt ----------
function advance(room, from) {
  const alive = room.seats.filter(p => p && isLive(p));
  if (alive.length === 1) return winUncontested(room);
  for (const s of [...room.needAct]) {
    const p = room.seats[s];
    if (!p || !canAct(p)) room.needAct.delete(s);
  }
  if (room.needAct.size === 0) return endStreet(room);
  setTurn(room, nextSeat(room, from, (p, s) => room.needAct.has(s)));
}

function setTurn(room, seat) {
  clearTimeout(room.timer);
  room.turn = seat;
  const p = room.seats[seat];
  const secs = p.connected ? TURN_SECONDS : 3; // người mất mạng: tự bỏ sau 3s
  room.turnTotal = secs * 1000;
  room.turnDeadline = Date.now() + room.turnTotal;
  const hand = room.handNo;
  room.timer = setTimeout(() => {
    if (room.handNo !== hand || room.turn !== seat || !isBetting(room)) return;
    const toCall = room.currentBet - p.bet;
    doAction(room, seat, toCall > 0 ? 'fold' : 'check', 0, true);
  }, room.turnTotal);
  broadcast(room);
}

// ---------- Xử lý hành động ----------
function doAction(room, seat, type, amount, auto = false) {
  if (!isBetting(room) || room.turn !== seat) return 'Chưa đến lượt bạn';
  const p = room.seats[seat];
  const toCall = room.currentBet - p.bet;

  if (type === 'allin') {
    amount = p.bet + p.chips;
    type = amount > room.currentBet ? 'raise' : 'call';
  }

  switch (type) {
    case 'fold':
      p.folded = true; p.lastAction = 'Bỏ bài';
      break;
    case 'check':
      if (toCall > 0) return 'Không thể check, phải theo hoặc bỏ';
      p.lastAction = 'Check';
      break;
    case 'call': {
      if (toCall <= 0) { p.lastAction = 'Check'; break; }
      const put = putChips(room, seat, toCall);
      p.lastAction = p.allIn ? 'All-in' : `Theo ${put}`;
      break;
    }
    case 'raise': {
      amount = Math.floor(Number(amount));
      if (!Number.isFinite(amount)) return 'Số tiền không hợp lệ';
      const maxTo = p.bet + p.chips;
      if (amount > maxTo) amount = maxTo;
      if (amount <= room.currentBet) return 'Phải tố cao hơn mức cược hiện tại';
      const minTo = room.currentBet + room.minRaise;
      if (amount < minTo && amount < maxTo) return `Tố tối thiểu lên ${minTo}`;
      const raiseBy = amount - room.currentBet;
      if (raiseBy >= room.minRaise) room.minRaise = raiseBy;
      const wasBet = room.currentBet === 0;
      room.currentBet = amount;
      putChips(room, seat, amount - p.bet);
      p.lastAction = p.allIn ? 'All-in' : `${wasBet ? 'Cược' : 'Tố'} ${amount}`;
      // Mọi người còn lại phải hành động lại
      room.seats.forEach((q, s) => { if (q && s !== seat && canAct(q)) room.needAct.add(s); });
      break;
    }
    default:
      return 'Hành động không hợp lệ';
  }
  if (auto) p.lastAction += ' (hết giờ)';
  room.needAct.delete(seat);
  addLog(room, `${p.name}: ${p.lastAction}`);
  clearTimeout(room.timer);
  advance(room, seat);
  return null;
}

// ---------- Hết vòng cược ----------
function endStreet(room) {
  clearTimeout(room.timer);
  room.seats.forEach(p => {
    if (!p) return;
    p.bet = 0;
    if (canAct(p)) p.lastAction = '';
  });
  room.currentBet = 0;
  room.minRaise = BIG_BLIND;
  if (room.phase === 'river') return showdown(room);

  const actors = room.seats.filter(p => p && canAct(p));
  if (actors.length <= 1) return runOut(room); // mọi người all-in → lật hết bài

  dealNext(room);
  room.needAct = new Set();
  room.seats.forEach((p, s) => { if (p && canAct(p)) room.needAct.add(s); });
  setTurn(room, nextSeat(room, room.dealer, (p, s) => room.needAct.has(s)));
}

function dealNext(room) {
  room.deck.pop(); // đốt 1 lá
  if (room.phase === 'preflop') {
    room.board.push(room.deck.pop(), room.deck.pop(), room.deck.pop());
    room.phase = 'flop';
  } else if (room.phase === 'flop') {
    room.board.push(room.deck.pop()); room.phase = 'turn';
  } else if (room.phase === 'turn') {
    room.board.push(room.deck.pop()); room.phase = 'river';
  }
}

function runOut(room) {
  room.turn = -1;
  room.seats.forEach((p, s) => { if (p && isLive(p)) room.revealed.add(s); });
  const hand = room.handNo;
  const step = () => {
    if (room.handNo !== hand) return;
    if (room.phase === 'river') return showdown(room);
    dealNext(room);
    broadcast(room);
    room.nextTimer = setTimeout(step, 1300);
  };
  broadcast(room);
  room.nextTimer = setTimeout(step, 1000);
}

// ---------- Chia pot (có pot phụ khi all-in) ----------
function buildPots(room) {
  const contrib = [];
  room.seats.forEach((p, s) => { if (p && p.total > 0) contrib.push({ s, total: p.total, live: isLive(p) }); });
  const levels = [...new Set(contrib.map(c => c.total))].sort((a, b) => a - b);
  const pots = [];
  let prev = 0, carry = 0;
  for (const lv of levels) {
    let amount = carry; carry = 0;
    const eligible = [];
    for (const c of contrib) {
      amount += Math.max(0, Math.min(c.total, lv) - prev);
      if (c.live && c.total >= lv) eligible.push(c.s);
    }
    prev = lv;
    if (amount === 0) continue;
    const last = pots[pots.length - 1];
    if (eligible.length === 0) {
      if (last) last.amount += amount; else carry = amount;
      continue;
    }
    if (last && last.eligible.length === eligible.length && last.eligible.every(s => eligible.includes(s))) {
      last.amount += amount;
    } else {
      pots.push({ amount, eligible });
    }
  }
  return pots;
}

function showdown(room) {
  clearTimeout(room.timer);
  room.turn = -1;
  room.phase = 'showdown';
  const contenders = [];
  room.seats.forEach((p, s) => {
    if (p && isLive(p)) {
      p.best = bestHand([...p.cards, ...room.board]);
      contenders.push(s);
      room.revealed.add(s);
    }
  });

  const winnings = {};
  const potResults = [];
  const fromDealer = s => (s - room.dealer - 1 + MAX_SEATS) % MAX_SEATS;
  buildPots(room).forEach((pot, i) => {
    let best = null, winners = [];
    pot.eligible.forEach(s => {
      const sc = room.seats[s].best.score;
      const c = best ? compareScore(sc, best) : 1;
      if (c > 0) { best = sc; winners = [s]; } else if (c === 0) winners.push(s);
    });
    winners.sort((a, b) => fromDealer(a) - fromDealer(b));
    const share = Math.floor(pot.amount / winners.length);
    let rem = pot.amount - share * winners.length;
    winners.forEach(s => {
      const w = share + (rem > 0 ? 1 : 0);
      if (rem > 0) rem--;
      winnings[s] = (winnings[s] || 0) + w;
    });
    const refund = pot.eligible.length === 1;
    potResults.push({
      label: refund ? 'Trả lại cược thừa' : (i === 0 ? 'Pot chính' : `Pot phụ ${i}`),
      amount: pot.amount,
      winners: winners.map(s => room.seats[s].name),
      hand: refund ? '' : room.seats[winners[0]].best.name,
    });
  });
  for (const s in winnings) room.seats[s].chips += winnings[s];

  room.result = {
    winners: Object.keys(winnings).map(Number),
    pots: potResults,
    hands: contenders.map(s => ({ seat: s, hand: room.seats[s].best.name, cards: room.seats[s].best.cards })),
  };
  potResults.filter(r => r.hand).forEach(r =>
    addLog(room, `${r.label} (${r.amount}): ${r.winners.join(', ')} thắng với ${r.hand}`));
  endHand(room);
}

function winUncontested(room) {
  clearTimeout(room.timer);
  room.turn = -1;
  room.phase = 'showdown';
  const s = room.seats.findIndex(p => p && isLive(p));
  const amount = potTotal(room);
  room.seats[s].chips += amount;
  room.result = {
    winners: [s],
    pots: [{ label: 'Pot', amount, winners: [room.seats[s].name], hand: 'mọi người bỏ bài' }],
    hands: [],
  };
  addLog(room, `${room.seats[s].name} thắng ${amount} (mọi người bỏ bài)`);
  endHand(room);
}

function endHand(room) {
  room.seats.forEach(p => { if (p) p.bet = 0; });
  broadcast(room);
  clearTimeout(room.nextTimer);
  room.nextTimer = setTimeout(() => startHand(room), NEXT_HAND_DELAY);
}

// ---------- Rời bàn ----------
function removePlayer(room, seat) {
  const p = room.seats[seat];
  if (!p) return;
  addLog(room, `${p.name} đã rời bàn`);
  if (isBetting(room) && isLive(p)) {
    p.leaving = true;
    if (room.turn === seat) {
      doAction(room, seat, 'fold');
    } else {
      p.folded = true; p.lastAction = 'Rời bàn';
      room.needAct.delete(seat);
      if (room.seats.filter(q => q && isLive(q)).length === 1) winUncontested(room);
    }
  } else if (p.inHand && room.phase === 'showdown') {
    p.leaving = true; // chờ hết ván mới xoá
  } else {
    room.seats[seat] = null;
  }
  ensureHost(room);
  broadcast(room);
}

// ================================================================
//  GỬI TRẠNG THÁI CHO TỪNG NGƯỜI (ẩn bài của người khác)
// ================================================================
function stateFor(room, token) {
  const you = room.seats.findIndex(p => p && p.token === token);
  const me = room.seats[you];
  let yourHand = '';
  if (me && me.inHand && me.cards.length && room.board.length >= 3) {
    yourHand = bestHand([...me.cards, ...room.board]).name;
  }
  return {
    code: room.code, phase: room.phase, handNo: room.handNo,
    board: room.board, pot: potTotal(room),
    currentBet: room.currentBet, minRaise: room.minRaise, bigBlind: BIG_BLIND,
    dealer: room.dealer, turn: room.turn,
    turnDeadline: room.turnDeadline, turnTotal: room.turnTotal, serverNow: Date.now(),
    you, isHost: room.hostToken === token, yourHand,
    result: room.result, log: room.log.slice(-40),
    seats: room.seats.map((p, s) => p && {
      name: p.name, chips: p.chips, bet: p.bet,
      folded: p.folded, allIn: p.allIn, inHand: p.inHand,
      connected: p.connected, leaving: !!p.leaving, lastAction: p.lastAction,
      cards: p.inHand ? ((s === you || room.revealed.has(s)) ? p.cards : p.cards.map(() => null)) : [],
    }),
  };
}

function broadcast(room) {
  for (const p of room.seats) {
    if (p && p.connected && p.socketId) io.to(p.socketId).emit('state', stateFor(room, p.token));
  }
}

// ================================================================
//  SOCKET.IO
// ================================================================
function ctx(socket) {
  const d = socket.data || {};
  const room = rooms.get(d.code);
  if (!room) return {};
  const seat = room.seats.findIndex(p => p && p.token === d.token);
  return { room, seat, p: room.seats[seat] };
}

io.on('connection', socket => {
  socket.on('join', (data, cb = () => {}) => {
    const code = String(data?.room || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
    const name = String(data?.name || '').replace(/[<>]/g, '').trim().slice(0, 16);
    const token = String(data?.token || '').slice(0, 64);
    if (!code || !name || !token) return cb({ error: 'Thiếu tên hoặc mã phòng' });

    let room = rooms.get(code);
    if (!room) { room = createRoom(code); rooms.set(code, room); }

    let seat = room.seats.findIndex(p => p && p.token === token);
    if (seat === -1) {
      seat = room.seats.findIndex(p => !p);
      if (seat === -1) return cb({ error: `Phòng đã đủ ${MAX_SEATS} người` });
      room.seats[seat] = {
        token, name, chips: START_CHIPS, cards: [], bet: 0, total: 0,
        folded: false, allIn: false, inHand: false, lastAction: '',
        connected: true, socketId: socket.id, disconnectedAt: 0,
      };
      addLog(room, `${name} đã vào bàn`);
    } else {
      const p = room.seats[seat];
      if (p.socketId && p.socketId !== socket.id) io.sockets.sockets.get(p.socketId)?.disconnect(true);
      Object.assign(p, { socketId: socket.id, connected: true, name, leaving: false });
    }
    room.emptySince = null;
    ensureHost(room);
    socket.data = { code, token };
    socket.join(code);
    cb({ ok: true, room: code });
    broadcast(room);
  });

  socket.on('start', () => {
    const { room, p } = ctx(socket);
    if (!room || !p || room.hostToken !== p.token || room.phase !== 'waiting') return;
    startHand(room);
  });

  socket.on('action', (data, cb = () => {}) => {
    const { room, seat, p } = ctx(socket);
    if (!room || !p) return cb({ error: 'Bạn chưa vào bàn' });
    const err = doAction(room, seat, String(data?.type || ''), data?.amount);
    cb({ error: err });
  });

  socket.on('rebuy', () => {
    const { room, p } = ctx(socket);
    if (!room || !p || p.chips > 0 || p.inHand) return;
    p.chips = START_CHIPS;
    addLog(room, `${p.name} mua thêm ${START_CHIPS} chip`);
    broadcast(room);
  });

  socket.on('chat', text => {
    const { room, p } = ctx(socket);
    text = String(text || '').trim().slice(0, 200);
    if (!room || !p || !text) return;
    addLog(room, text, p.name);
    broadcast(room);
  });

  socket.on('leave', () => {
    const { room, seat } = ctx(socket);
    if (room && seat >= 0) removePlayer(room, seat);
    socket.data = {};
  });

  socket.on('disconnect', () => {
    const { room, seat, p } = ctx(socket);
    if (!room || !p || p.socketId !== socket.id) return;
    p.connected = false;
    p.disconnectedAt = Date.now();
    ensureHost(room);
    if (room.turn === seat && isBetting(room)) setTurn(room, seat); // rút ngắn thời gian chờ
    else broadcast(room);
  });
});

// Xoá phòng không còn ai sau 10 phút
setInterval(() => {
  const now = Date.now();
  for (const [code, room] of rooms) {
    const anyone = room.seats.some(p => p && p.connected);
    if (anyone) { room.emptySince = null; continue; }
    if (!room.emptySince) room.emptySince = now;
    else if (now - room.emptySince > 10 * 60 * 1000) { clearTimers(room); rooms.delete(code); }
  }
}, 60 * 1000);

if (require.main === module) {
  server.listen(PORT, () => console.log(`Poker server chạy tại http://localhost:${PORT}`));
}

module.exports = { server, rooms, bestHand, compareScore, buildPots, createRoom };
