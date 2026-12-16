import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requireOwner } from '@/lib/auth/serverAuth';
import { getSupabaseAdmin } from '@/lib/supabase/server';
import { jsonError } from '@/lib/supabase/apiHelpers';

const dateRegex = /^\d{4}-\d{2}-\d{2}$/;

const createExpenseSchema = z.object({
  category_id: z.string().uuid('Vui lòng chọn danh mục chi phí.'),
  amount_vnd: z.number().int().positive('Số tiền chi phí phải lớn hơn 0.'),
  expense_date: z.string().regex(dateRegex, 'Ngày chi không hợp lệ.'),
  note: z.string().trim().max(500).default(''),
});

const updateExpenseSchema = z.object({
  id: z.string().uuid('Khoản chi phí không hợp lệ.'),
  category_id: z.string().uuid('Vui lòng chọn danh mục chi phí.'),
  amount_vnd: z.number().int().positive('Số tiền chi phí phải lớn hơn 0.'),
  expense_date: z.string().regex(dateRegex, 'Ngày chi không hợp lệ.'),
  note: z.string().trim().max(500).default(''),
});

const deleteExpenseSchema = z.object({
  id: z.string().uuid('Khoản chi phí không hợp lệ.'),
});

export async function GET(request: Request) {
  const auth = await requireOwner();
  if (auth.error) return auth.error;

  try {
    const url = new URL(request.url);
    const from = url.searchParams.get('from');
    const to = url.searchParams.get('to');

    const supabase = getSupabaseAdmin();
    let query = supabase
      .from('expenses')
      .select(
        'id, category_id, category_name, amount_vnd, expense_date, note, created_by, created_by_name, created_at, updated_at'
      )
      .order('expense_date', { ascending: false })
      .order('created_at', { ascending: false })
      .limit(500);

    if (from && dateRegex.test(from)) {
      query = query.gte('expense_date', from);
    }
    if (to && dateRegex.test(to)) {
      query = query.lte('expense_date', to);
    }

    const { data, error } = await query;
    if (error) {
      return jsonError(
        error,
        'Không thể tải danh sách chi phí. Vui lòng kiểm tra đã chạy file SQL nâng cấp trên Supabase chưa.',
        500
      );
    }

    const expenses = (data ?? []).map((row) => ({
      ...row,
      amount_vnd: Number(row.amount_vnd) || 0,
    }));

    return NextResponse.json(
      { expenses },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (err) {
    return jsonError(err, 'Không thể tải danh sách chi phí.', 500);
  }
}

export async function POST(request: Request) {
  const auth = await requireOwner();
  if (auth.error) return auth.error;

  try {
    const body = createExpenseSchema.parse(await request.json());
    const supabase = getSupabaseAdmin();

    const { data: cat, error: catErr } = await supabase
      .from('expense_categories')
      .select('id, name')
      .eq('id', body.category_id)
      .maybeSingle();

    if (catErr || !cat) {
      return NextResponse.json(
        { error: 'Danh mục chi phí không tồn tại.' },
        { status: 400 }
      );
    }

    const { data, error } = await supabase
      .from('expenses')
      .insert({
        category_id: cat.id,
        category_name: cat.name,
        amount_vnd: body.amount_vnd,
        expense_date: body.expense_date,
        note: body.note,
        created_by: auth.user.id,
        created_by_name: auth.user.full_name,
      })
      .select(
        'id, category_id, category_name, amount_vnd, expense_date, note, created_by, created_by_name, created_at, updated_at'
      )
      .single();

    if (error) return jsonError(error, 'Không thể thêm khoản chi phí.', 400);
    return NextResponse.json({
      expense: { ...data, amount_vnd: Number(data.amount_vnd) || 0 },
    });
  } catch (err) {
    return jsonError(err, 'Không thể thêm khoản chi phí.', 400);
  }
}

export async function PATCH(request: Request) {
  const auth = await requireOwner();
  if (auth.error) return auth.error;

  try {
    const body = updateExpenseSchema.parse(await request.json());
    const supabase = getSupabaseAdmin();

    const { data: cat, error: catErr } = await supabase
      .from('expense_categories')
      .select('id, name')
      .eq('id', body.category_id)
      .maybeSingle();

    if (catErr || !cat) {
      return NextResponse.json(
        { error: 'Danh mục chi phí không tồn tại.' },
        { status: 400 }
      );
    }

    const { data, error } = await supabase
      .from('expenses')
      .update({
        category_id: cat.id,
        category_name: cat.name,
        amount_vnd: body.amount_vnd,
        expense_date: body.expense_date,
        note: body.note,
        updated_at: new Date().toISOString(),
      })
      .eq('id', body.id)
      .select(
        'id, category_id, category_name, amount_vnd, expense_date, note, created_by, created_by_name, created_at, updated_at'
      )
      .single();

    if (error) return jsonError(error, 'Không thể cập nhật khoản chi phí.', 400);
    return NextResponse.json({
      expense: { ...data, amount_vnd: Number(data.amount_vnd) || 0 },
    });
  } catch (err) {
    return jsonError(err, 'Không thể cập nhật khoản chi phí.', 400);
  }
}

export async function DELETE(request: Request) {
  const auth = await requireOwner();
  if (auth.error) return auth.error;

  try {
    const body = deleteExpenseSchema.parse(await request.json());
    const supabase = getSupabaseAdmin();

    const { error } = await supabase
      .from('expenses')
      .delete()
      .eq('id', body.id);

    if (error) return jsonError(error, 'Không thể xóa khoản chi phí.', 400);
    return NextResponse.json({ deleted: true });
  } catch (err) {
    return jsonError(err, 'Không thể xóa khoản chi phí.', 400);
  }
}
