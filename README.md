# ♠ Poker Online – Texas Hold'em nhiều người chơi

Game poker (No-Limit Texas Hold'em) chơi online qua trình duyệt, 2–8 người/bàn.
Một người tạo phòng, gửi link cho bạn bè, mọi người vào là chơi được, cả trên máy tính lẫn điện thoại.

## Tính năng
- Tạo phòng bằng mã, gửi link mời (`?room=MÃ`)
- Luật Texas Hold'em đầy đủ: blind, pre-flop / flop / turn / river, check, theo, tố, all-in
- Tự tính **pot phụ** khi có người all-in, tự chia pot khi hoà
- Tự đánh giá bài (Mậu thầu → Thùng phá sảnh), làm nổi bật 5 lá thắng
- Bài của người khác được **giấu ở server**, không ai xem trộm được qua code trình duyệt
- Mỗi lượt có 30 giây, hết giờ thì tự check hoặc bỏ bài
- Rớt mạng / tải lại trang vẫn vào lại đúng ghế, giữ nguyên chip
- Chat trong phòng, âm báo khi đến lượt, nút mua thêm chip khi hết tiền

## Chạy thử trên máy
Cần cài [Node.js](https://nodejs.org) bản 18 trở lên.

```bash
cd poker-online
npm install
npm start
```
Mở trình duyệt vào **http://localhost:3000**

## Chơi với bạn bè
**Cùng mạng Wi-Fi:** xem IP máy bạn (Windows: gõ `ipconfig`, tìm dòng IPv4, ví dụ `192.168.1.5`).
Bạn bè mở `http://192.168.1.5:3000`. Nếu không vào được, cho phép Node.js qua Windows Firewall.

**Khác mạng (qua Internet), cách nhanh:** giữ server đang chạy, mở thêm một cửa sổ lệnh rồi dùng một trong hai:
```bash
npx cloudflared tunnel --url http://localhost:3000
# hoặc: ngrok http 3000   (cần tạo tài khoản ngrok)
```
Lệnh sẽ in ra một đường link `https://...`, gửi link đó cho bạn bè. Máy bạn phải bật thì mọi người mới chơi được.

**Chạy luôn trên mạng (không cần bật máy):** đưa thư mục lên GitHub, rồi tạo *Web Service* trên Render.com hoặc Railway.app:
- Build command: `npm install`
- Start command: `npm start`

(Gói miễn phí có thể "ngủ" khi không ai dùng, lần đầu vào sẽ chậm vài giây.)

## Chỉnh luật chơi
Sửa phần đầu file `server.js`:
```js
const START_CHIPS = 1000;   // chip ban đầu
const SMALL_BLIND = 10;
const BIG_BLIND = 20;
const MAX_SEATS = 8;
const TURN_SECONDS = 30;    // giây mỗi lượt
```

## Cấu trúc
```
poker-online/
├── server.js          # Server: phòng, luật chơi, chia bài, tính thắng thua
├── public/index.html  # Giao diện người chơi
└── package.json
```
Chip trong game chỉ để chơi vui, không liên quan đến tiền thật.
