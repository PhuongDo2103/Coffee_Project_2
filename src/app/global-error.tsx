'use client';

import React from 'react';

export default function GlobalErrorBoundary({
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <html lang="vi">
      <body
        style={{
          margin: 0,
          minHeight: '100vh',
          backgroundColor: '#ECEAE2',
          color: '#1E2521',
          fontFamily: 'system-ui, -apple-system, sans-serif',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: '16px',
        }}
      >
        <div
          role="alert"
          style={{
            width: '100%',
            maxWidth: '420px',
            backgroundColor: '#FFFFFF',
            border: '1px solid #E8C5C5',
            borderRadius: '12px',
            padding: '28px 24px',
            textAlign: 'center',
          }}
        >
          <h1 style={{ fontSize: '20px', fontWeight: 700, margin: '0 0 8px' }}>
            Hệ thống tạm gặp sự cố
          </h1>
          <p style={{ fontSize: '14px', color: '#5A645E', lineHeight: 1.5, margin: '0 0 20px' }}>
            Dữ liệu của quán vẫn an toàn. Vui lòng bấm tải lại trang hoặc quay về màn hình chính.
          </p>
          <div style={{ display: 'flex', gap: '8px', justifyContent: 'center', flexWrap: 'wrap' }}>
            <button
              type="button"
              onClick={reset}
              style={{
                height: '40px',
                padding: '0 18px',
                borderRadius: '8px',
                border: 'none',
                backgroundColor: '#315C48',
                color: '#FFFFFF',
                fontSize: '14px',
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              Thử lại
            </button>
            <a
              href="/dashboard"
              style={{
                height: '40px',
                padding: '0 18px',
                borderRadius: '8px',
                border: '1px solid #DCE1DD',
                backgroundColor: '#FFFFFF',
                color: '#252B28',
                fontSize: '14px',
                fontWeight: 500,
                display: 'inline-flex',
                alignItems: 'center',
                textDecoration: 'none',
              }}
            >
              Quay lại Quản lý thẻ
            </a>
          </div>
        </div>
      </body>
    </html>
  );
}
