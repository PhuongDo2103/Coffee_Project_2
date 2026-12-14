# Hướng dẫn khởi tạo Supabase cho Cà Phê Học Bài (CoffeeTime)

Hệ thống đã xóa hoàn toàn dữ liệu mẫu (Mock Data) và sẵn sàng chạy 100% trên Supabase PostgreSQL.

## 4 bước cài đặt Supabase (~2 phút)

1. Tạo Project mới trên [supabase.com](https://supabase.com) (nên chọn Region **Singapore `ap-southeast-1`**).
2. Vào **Database → Extensions** → bật **`pg_cron`** (để hệ thống tự động kết thúc thẻ hết giờ mỗi 1 phút kể cả khi đóng trình duyệt).
3. Vào **SQL Editor → New query** → copy toàn bộ nội dung file [`supabase/full_setup.sql`](./full_setup.sql) dán vào → bấm **Run**.
   - Script khởi tạo đầy đủ 20 thẻ (`01..20`), 3 gói dịch vụ (`1h` = 39.000đ, `2h` = 59.000đ, `3h` = 79.000đ), bảng kho nguyên liệu, kiểm kê nguyên tử, hồ sơ nhân sự, chấm công QR, bảng lương, bảo mật RLS và toàn bộ hàm RPC.
   - **Không có dữ liệu mẫu giả**. Chỉ tạo duy nhất 1 tài khoản Chủ quán ban đầu:
     - Tên đăng nhập: `owner`
     - Mật khẩu mặc định: `owner123` *(vui lòng vào mục **Nhân sự & Lương → Sửa** đổi mật khẩu ngay sau khi đăng nhập lần đầu)*.
4. Vào **Project Settings → API**, lấy 3 giá trị cấu hình dán vào `.env.local` (chạy máy cá nhân) hoặc **Vercel → Settings → Environment Variables**:
   - `NEXT_PUBLIC_SUPABASE_URL`
   - `NEXT_PUBLIC_SUPABASE_ANON_KEY`
   - `SUPABASE_SERVICE_ROLE_KEY` *(chỉ đặt trên server, không lộ ra trình duyệt)*
   - `AUTH_SESSION_SECRET` *(chuỗi ngẫu nhiên dài >= 32 ký tự để ký HttpOnly session cookie)*

## Reset dữ liệu test trước khi khai trương

Nếu bạn test thử trên Supabase trước khi giao quán, chạy file [`supabase/reset_test_data.sql`](./reset_test_data.sql) trong SQL Editor để xóa sạch dữ liệu giao dịch/kho/chấm công test mà vẫn giữ nguyên cấu trúc bảng, 20 thẻ, 3 gói giá và tài khoản `owner`.
