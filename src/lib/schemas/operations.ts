import { z } from 'zod';

export const createEmployeeSchema = z.object({
  username: z
    .string()
    .trim()
    .toLowerCase()
    .min(3, 'Tên đăng nhập tối thiểu 3 ký tự.')
    .max(32, 'Tên đăng nhập tối đa 32 ký tự.')
    .regex(/^[a-z0-9._-]+$/, 'Tên đăng nhập chỉ gồm chữ thường, số và dấu . _ -'),
  password: z
    .string()
    .min(6, 'Mật khẩu tối thiểu 6 ký tự.')
    .max(64, 'Mật khẩu tối đa 64 ký tự.'),
  full_name: z.string().trim().min(2, 'Họ tên tối thiểu 2 ký tự.'),
  phone: z.string().trim().min(9, 'Số điện thoại không hợp lệ.').max(15),
  role: z.enum(['owner', 'staff']).default('staff'),
  start_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Ngày bắt đầu không hợp lệ.'),
  hourly_rate_vnd: z.number().int().min(0, 'Mức lương theo giờ không được âm.'),
});

export const updateEmployeeSchema = z.object({
  id: z.string().min(1),
  full_name: z.string().trim().min(2, 'Họ tên tối thiểu 2 ký tự.'),
  phone: z.string().trim().min(9, 'Số điện thoại không hợp lệ.').max(15),
  start_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Ngày bắt đầu không hợp lệ.'),
  hourly_rate_vnd: z.number().int().min(0, 'Mức lương theo giờ không được âm.'),
  employment_status: z.enum(['active', 'inactive']),
  new_password: z
    .string()
    .min(6, 'Mật khẩu mới tối thiểu 6 ký tự.')
    .optional()
    .or(z.literal('')),
});

export const createIngredientSchema = z.object({
  name: z.string().trim().min(2, 'Tên nguyên liệu tối thiểu 2 ký tự.'),
  category: z.string().trim().min(1, 'Vui lòng chọn hoặc nhập nhóm nguyên liệu.'),
  unit: z.string().trim().min(1, 'Vui lòng chọn hoặc nhập đơn vị tính.'),
  min_stock: z.number().min(0, 'Ngưỡng tồn tối thiểu không được âm.'),
  initial_stock: z.number().min(0, 'Tồn ban đầu không được âm.').default(0),
});

export const updateIngredientSchema = z.object({
  id: z.string().min(1),
  name: z.string().trim().min(2, 'Tên nguyên liệu tối thiểu 2 ký tự.'),
  category: z.string().trim().min(1, 'Vui lòng chọn nhóm nguyên liệu.'),
  unit: z.string().trim().min(1, 'Vui lòng chọn đơn vị tính.'),
  min_stock: z.number().min(0, 'Ngưỡng tồn tối thiểu không được âm.'),
});

export const stockInSchema = z.object({
  idempotency_key: z.string().trim().min(8).max(128).optional(),
  occurred_at: z.string().optional(),
  note: z.string().trim().max(300).optional(),
  items: z
    .array(
      z.object({
        ingredient_id: z.string().min(1, 'Vui lòng chọn nguyên liệu.'),
        quantity: z.number().positive('Số lượng nhập phải lớn hơn 0.'),
        unit_price_vnd: z.number().int().min(0, 'Đơn giá không được âm.'),
      })
    )
    .min(1, 'Phiếu nhập phải có ít nhất 1 nguyên liệu.'),
});

export const stockOutSchema = z.object({
  idempotency_key: z.string().trim().min(8).max(128).optional(),
  occurred_at: z.string().optional(),
  reason: z.string().trim().min(2, 'Vui lòng nhập hoặc chọn lý do xuất kho.'),
  note: z.string().trim().max(300).optional(),
  items: z
    .array(
      z.object({
        ingredient_id: z.string().min(1, 'Vui lòng chọn nguyên liệu.'),
        quantity: z.number().positive('Số lượng xuất phải lớn hơn 0.'),
      })
    )
    .min(1, 'Phiếu xuất phải có ít nhất 1 nguyên liệu.'),
});

export const stocktakeItemInputSchema = z.object({
  ingredient_id: z.string().min(1, 'Vui lòng chọn nguyên liệu cần kiểm kê.'),
  actual_stock: z.number().min(0, 'Số lượng thực tế không được âm.'),
  reason: z.string().trim().max(300).default(''),
});

export const createStocktakeSchema = z.object({
  idempotency_key: z.string().trim().min(8).max(128).optional(),
  items: z
    .array(stocktakeItemInputSchema)
    .min(1, 'Phiếu kiểm kê phải có ít nhất 1 nguyên liệu.'),
  note: z.string().trim().max(300).optional(),
  evidence_photo_url: z.string().nullable().optional(),
  submit_immediately: z.boolean().default(true),
});

export const resolveAttendanceSchema = z.object({
  attendance_id: z.string().min(1),
  check_in_at: z.string().min(1, 'Vui lòng nhập giờ vào ca.'),
  check_out_at: z.string().min(1, 'Vui lòng nhập giờ ra ca.'),
  note: z.string().trim().min(2, 'Vui lòng ghi chú lý do xác nhận/điều chỉnh.'),
});
