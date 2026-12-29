# Hướng dẫn

## 1. Tạo bot
1. Vào discord.com/developers/applications > New Application > Bot > Reset Token, sao chép token.
2. Trong tab Bot, bật **Message Content Intent**.
3. OAuth2 > URL Generator: chọn `bot` và `applications.commands`. Quyền: Manage Channels, Manage Roles,
   View Channels, Send Messages, Embed Links, Read Message History, Connect, Speak, Move Members.
4. Trong Cài đặt server > Vai trò, kéo role của bot **lên trên** khacmua, sơ cấp, trung cấp, đẳng cấp.

## 2. Chạy trên VS Code
1. Cài Node.js bản LTS, mở thư mục này.
2. Đổi tên `.env.example` thành `.env` rồi điền thông tin.
3. Chạy `npm install` rồi `npm start`.

## 3. Nối SePay
1. Trong SePay, bật tích hợp Discord và chọn một kênh riêng chỉ admin và bot xem được.
2. Gõ `/checkpay` trong kênh đó.
3. Giữ kênh này riêng tư, không cho người khác thêm bot hoặc webhook vào.
4. Chuyển thử một đơn. Nếu bot không duyệt, xem log "Tin SePay" để chỉnh cách đọc.

## 4. Đăng lên Railway
1. Đưa code lên GitHub (repo private, không đưa file `.env`).
2. railway.com > New Project > Deploy from GitHub repo.
3. Thêm các biến trong `.env` vào tab Variables.
4. Gắn một Volume vào service (mount path `/data`) và đặt `DATA_DIR=/data` để không mất đơn khi deploy lại.
5. Tắt bot trên máy để tránh chạy 2 bản cùng lúc.
