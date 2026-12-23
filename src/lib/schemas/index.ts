import { z } from 'zod';

export const packageCodeSchema = z.enum(['1h', '2h', '3h']);
export const paymentMethodSchema = z.enum(['cash', 'transfer']);
export const cancelReasonCodeSchema = z.enum([
  'staff_mistake',
  'customer_stopped',
  'shop_issue',
  'other',
]);

export const startSessionSchema = z.object({
  mica_id: z.number().int().min(1).max(100),
  package_code: packageCodeSchema,
  payment_method: paymentMethodSchema,
  idempotency_key: z.string().min(8),
  quantity: z.number().int().min(1, 'Số lượng tối thiểu là 1.').max(20, 'Số lượng tối đa là 20.').default(1),
  customer_name: z
    .string()
    .trim()
    .max(100, 'Tên khách hàng tối đa 100 ký tự.')
    .optional(),
});

export const extendSessionSchema = z.object({
  session_id: z.string().min(1),
  package_code: packageCodeSchema,
  payment_method: paymentMethodSchema,
  idempotency_key: z.string().min(8),
  quantity: z.number().int().min(1, 'Số lượng tối thiểu là 1.').max(20, 'Số lượng tối đa là 20.').default(1),
});

export const checkoutSessionSchema = z.object({
  session_id: z.string().min(1),
});

export const cancelSessionSchema = z
  .object({
    session_id: z.string().min(1),
    reason_code: cancelReasonCodeSchema,
    custom_reason: z.string().trim().max(300).optional(),
    has_refund: z.boolean(),
    refund_amount_vnd: z.number().int().min(0).optional(),
    refund_note: z.string().trim().max(300).optional(),
  })
  .superRefine((val, ctx) => {
    if (val.reason_code === 'other' && (!val.custom_reason || val.custom_reason.length < 3)) {
      ctx.addIssue({
        code: 'custom',
        path: ['custom_reason'],
        message: 'Vui lòng nhập lý do hủy chi tiết (tối thiểu 3 ký tự).',
      });
    }
    if (val.has_refund && (!val.refund_amount_vnd || val.refund_amount_vnd <= 0)) {
      ctx.addIssue({
        code: 'custom',
        path: ['refund_amount_vnd'],
        message: 'Vui lòng nhập số tiền hoàn lớn hơn 0đ.',
      });
    }
  });

export type StartSessionInput = z.input<typeof startSessionSchema>;
export type ExtendSessionInput = z.input<typeof extendSessionSchema>;
export type CheckoutSessionInput = z.infer<typeof checkoutSessionSchema>;
export type CancelSessionInput = z.infer<typeof cancelSessionSchema>;

export const CANCEL_REASON_LABELS: Record<z.infer<typeof cancelReasonCodeSchema>, string> = {
  staff_mistake: 'Nhân viên thao tác nhầm',
  customer_stopped: 'Khách không tiếp tục sử dụng',
  shop_issue: 'Sự cố từ phía quán',
  other: 'Lý do khác',
};

export const PAYMENT_METHOD_LABELS: Record<z.infer<typeof paymentMethodSchema>, string> = {
  cash: 'Tiền mặt',
  transfer: 'Chuyển khoản',
};
