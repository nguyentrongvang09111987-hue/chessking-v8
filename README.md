
# ChessKing V8

Telegram Chess Mini App – kết hợp chơi với AI và người thật.

## Cấu trúc dự án

- index.html: Giao diện chính
- style.css: Thiết kế và hiển thị
- game.js: Luật chơi và quản lý ván cờ
- ai.js: Trí tuệ nhân tạo
- online.js: Kết nối chơi trực tuyến
- server/server.js: Máy chủ multiplayer
- server/package.json: Thư viện máy chủ

## Chạy máy chủ

Yêu cầu Node.js.

Mở terminal tại thư mục server và chạy:

```bash
npm install
npm start
```

Máy chủ mặc định chạy tại:

http://localhost:3000

## Triển khai

1. Đưa mã nguồn lên GitHub.
2. Triển khai thư mục server lên dịch vụ hỗ trợ Node.js.
3. Cấu hình biến PORT nếu dịch vụ yêu cầu.
4. Cập nhật SERVER_URL trong online.js thành URL máy chủ đã triển khai.
5. Đưa giao diện lên dịch vụ hosting hỗ trợ HTTPS.
6. Cấu hình Telegram Mini App trỏ đến URL giao diện.

## Chế độ chơi

- Chơi với AI.
- Chơi với người thật khi máy chủ trực tuyến hoạt động.
- 5 cấp độ từ Beginner đến Grandmaster.

## Lưu ý

Token hiện tại là điểm trong game, chưa phải tiền điện tử.

Đây là bản khung ban đầu. Cần kiểm tra và hoàn thiện kết nối giữa giao diện, AI và máy chủ trước khi phát hành chính thức.
