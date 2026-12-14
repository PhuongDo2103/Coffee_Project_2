import Link from 'next/link';

export default function NotFoundPage() {
  return (
    <div className="min-h-screen bg-[#ECEAE2] flex items-center justify-center p-4">
      <div className="w-full max-w-md rounded-xl bg-white border border-[#DCDCD3] p-6 sm:p-8 text-center space-y-4">
        <div className="mx-auto inline-flex h-12 w-12 items-center justify-center rounded-xl bg-[#E9F0EA] text-lg font-bold text-[#274A39] tabular-nums">
          404
        </div>
        <div className="space-y-1.5">
          <h1 className="font-display text-2xl font-semibold text-[#1E2521]">
            Không tìm thấy trang này
          </h1>
          <p className="text-sm text-[#5A645E] leading-relaxed">
            Đường dẫn bạn vừa mở không tồn tại hoặc đã được thay đổi. Vui lòng quay lại màn hình chính để tiếp tục.
          </p>
        </div>
        <div className="pt-2">
          <Link
            href="/dashboard"
            className="inline-flex h-10 items-center justify-center rounded-md bg-[#315C48] px-5 text-sm font-medium text-white hover:bg-[#274A39] transition-colors"
          >
            Quay lại Quản lý thẻ
          </Link>
        </div>
      </div>
    </div>
  );
}
