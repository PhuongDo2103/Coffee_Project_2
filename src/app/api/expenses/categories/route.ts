import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requireOwner } from '@/lib/auth/serverAuth';
import { getSupabaseAdmin } from '@/lib/supabase/server';
import { jsonError } from '@/lib/supabase/apiHelpers';

const createCategorySchema = z.object({
  name: z.string().trim().min(2, 'Tên danh mục phải có ít nhất 2 ký tự.').max(80),
});

const updateCategorySchema = z.object({
  id: z.string().uuid('Danh mục không hợp lệ.'),
  name: z.string().trim().min(2, 'Tên danh mục phải có ít nhất 2 ký tự.').max(80),
});

const deleteCategorySchema = z.object({
  id: z.string().uuid('Danh mục không hợp lệ.'),
});

export async function GET() {
  const auth = await requireOwner();
  if (auth.error) return auth.error;

  try {
    const supabase = getSupabaseAdmin();
    const { data, error } = await supabase
      .from('expense_categories')
      .select('id, name, is_default, active, sort_order, created_at')
      .eq('active', true)
      .order('sort_order', { ascending: true })
      .order('name', { ascending: true });

    if (error) {
      return jsonError(
        error,
        'Không thể tải danh mục chi phí. Vui lòng kiểm tra đã chạy file SQL nâng cấp trên Supabase chưa.',
        500
      );
    }

    return NextResponse.json(
      { categories: data ?? [] },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (err) {
    return jsonError(err, 'Không thể tải danh mục chi phí.', 500);
  }
}

export async function POST(request: Request) {
  const auth = await requireOwner();
  if (auth.error) return auth.error;

  try {
    const body = createCategorySchema.parse(await request.json());
    const supabase = getSupabaseAdmin();

    const { data: existing } = await supabase
      .from('expense_categories')
      .select('id, active')
      .ilike('name', body.name)
      .maybeSingle();

    if (existing) {
      if (!existing.active) {
        const { data: reactivated, error: reactErr } = await supabase
          .from('expense_categories')
          .update({ active: true, name: body.name })
          .eq('id', existing.id)
          .select('id, name, is_default, active, sort_order, created_at')
          .single();
        if (reactErr) return jsonError(reactErr, 'Không thể khôi phục danh mục.', 400);
        return NextResponse.json({ category: reactivated });
      }
      return NextResponse.json(
        { error: 'Danh mục chi phí này đã tồn tại.' },
        { status: 409 }
      );
    }

    const { data, error } = await supabase
      .from('expense_categories')
      .insert({ name: body.name, is_default: false, active: true, sort_order: 50 })
      .select('id, name, is_default, active, sort_order, created_at')
      .single();

    if (error) return jsonError(error, 'Không thể thêm danh mục chi phí.', 400);
    return NextResponse.json({ category: data });
  } catch (err) {
    return jsonError(err, 'Không thể thêm danh mục chi phí.', 400);
  }
}

export async function PATCH(request: Request) {
  const auth = await requireOwner();
  if (auth.error) return auth.error;

  try {
    const body = updateCategorySchema.parse(await request.json());
    const supabase = getSupabaseAdmin();

    const { data, error } = await supabase
      .from('expense_categories')
      .update({ name: body.name })
      .eq('id', body.id)
      .select('id, name, is_default, active, sort_order, created_at')
      .single();

    if (error) return jsonError(error, 'Không thể đổi tên danh mục chi phí.', 400);

    // Keep expense records' display category_name synchronized
    await supabase
      .from('expenses')
      .update({ category_name: body.name })
      .eq('category_id', body.id);

    return NextResponse.json({ category: data });
  } catch (err) {
    return jsonError(err, 'Không thể cập nhật danh mục chi phí.', 400);
  }
}

export async function DELETE(request: Request) {
  const auth = await requireOwner();
  if (auth.error) return auth.error;

  try {
    const body = deleteCategorySchema.parse(await request.json());
    const supabase = getSupabaseAdmin();

    const { error } = await supabase
      .from('expense_categories')
      .update({ active: false })
      .eq('id', body.id);

    if (error) return jsonError(error, 'Không thể xóa danh mục chi phí.', 400);
    return NextResponse.json({ deleted: true });
  } catch (err) {
    return jsonError(err, 'Không thể xóa danh mục chi phí.', 400);
  }
}
