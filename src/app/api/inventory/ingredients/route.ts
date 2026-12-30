import { NextResponse } from 'next/server';
import { z } from 'zod';
import {
  fetchVerifiedSessionUser,
  readVerifiedCookiePayload,
  requireOwner,
  unauthorizedResponse,
} from '@/lib/auth/serverAuth';
import { getSupabaseAdmin } from '@/lib/supabase/server';
import { jsonError } from '@/lib/supabase/apiHelpers';
import { mapIngredientRow } from '@/lib/supabase/operationsHelpers';
import { roundQty } from '@/lib/constants';

const createIngredientSchema = z.object({
  name: z.string().trim().min(1, 'Tên nguyên liệu không được để trống.'),
  category: z.string().trim().min(1, 'Nhóm nguyên liệu không được để trống.'),
  unit: z.string().trim().min(1, 'Đơn vị tính không được để trống.'),
  min_stock: z.number().min(0, 'Ngưỡng tồn tối thiểu không được âm.'),
  initial_stock: z.number().min(0, 'Tồn ban đầu không được âm.').optional(),
  is_line_item: z.boolean().optional(),
});

const patchIngredientSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('update'),
    id: z.string().uuid('Mã nguyên liệu không hợp lệ.'),
    name: z.string().trim().min(1).optional(),
    category: z.string().trim().min(1).optional(),
    unit: z.string().trim().min(1).optional(),
    min_stock: z.number().min(0).optional(),
    is_line_item: z.boolean().optional(),
  }),
  z.object({
    action: z.literal('toggle_status'),
    id: z.string().uuid('Mã nguyên liệu không hợp lệ.'),
    active: z.boolean(),
  }),
]);

export async function GET(request: Request) {
  const parsed = await readVerifiedCookiePayload();
  if (!parsed) return unauthorizedResponse();

  try {
    const { searchParams } = new URL(request.url);
    const includeInactive = searchParams.get('includeInactive') === 'true';
    const supabase = getSupabaseAdmin();

    let query = supabase
      .from('ingredients')
      .select(
        'id, code, name, category, unit, current_stock, min_stock, is_line_item, status, last_unit_cost_vnd, created_at, updated_at'
      )
      .order('name', { ascending: true });

    if (!includeInactive) {
      query = query.eq('status', 'active');
    }

    const [user, ingRes] = await Promise.all([
      fetchVerifiedSessionUser(parsed),
      query,
    ]);

    if (!user) return unauthorizedResponse();
    if (ingRes.error) {
      return jsonError(ingRes.error, 'Không thể tải danh mục nguyên liệu.', 500);
    }

    return NextResponse.json(
      {
        ingredients: (ingRes.data ?? []).map((r) =>
          mapIngredientRow(r as Record<string, unknown>)
        ),
      },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (err) {
    return jsonError(err, 'Không thể tải danh mục nguyên liệu.', 500);
  }
}

export async function POST(request: Request) {
  const auth = await requireOwner();
  if (auth.error) return auth.error;

  try {
    const body = createIngredientSchema.parse(await request.json());
    const supabase = getSupabaseAdmin();

    const { data: existing, error: dupErr } = await supabase
      .from('ingredients')
      .select('id, name')
      .ilike('name', body.name);
    if (dupErr) return jsonError(dupErr, 'Lỗi kiểm tra trùng tên nguyên liệu.', 500);
    if ((existing ?? []).some((e) => e.name.trim().toLowerCase() === body.name.toLowerCase())) {
      return NextResponse.json(
        { error: `Nguyên liệu "${body.name}" đã tồn tại trong danh mục.` },
        { status: 400 }
      );
    }

    const { data: allCodes } = await supabase.from('ingredients').select('code');
    let maxNum = 0;
    for (const row of allCodes ?? []) {
      const m = /^NL-(\d+)$/.exec(String(row.code ?? ''));
      if (m) maxNum = Math.max(maxNum, Number(m[1]));
    }
    const nextCode = `NL-${String(maxNum + 1).padStart(3, '0')}`;

    const initQty = roundQty(body.initial_stock ?? 0);
    const { data, error } = await supabase
      .from('ingredients')
      .insert({
        code: nextCode,
        name: body.name,
        category: body.category,
        unit: body.unit,
        current_stock: initQty,
        min_stock: roundQty(body.min_stock),
        is_line_item: Boolean(body.is_line_item),
        status: 'active',
        last_unit_cost_vnd: null,
      })
      .select('*')
      .single();

    if (error) return jsonError(error, 'Không thể thêm nguyên liệu.', 400);

    if (initQty > 0) {
      await supabase.from('stock_movements').insert({
        ingredient_id: data.id,
        ingredient_name: data.name,
        category: data.category,
        unit: data.unit,
        movement_type: 'adjust_increase',
        quantity: initQty,
        signed_delta: initQty,
        reference_code: `DK-${nextCode}`,
        reference_id: data.id,
        actor_id: auth.user.id,
        actor_name: auth.user.full_name,
        reason: 'Tồn ban đầu',
        note: null,
        occurred_at: data.created_at,
      });
    }

    return NextResponse.json({
      ingredient: mapIngredientRow(data as Record<string, unknown>),
    });
  } catch (err) {
    return jsonError(err, 'Không thể thêm nguyên liệu.', 400);
  }
}

export async function PATCH(request: Request) {
  const auth = await requireOwner();
  if (auth.error) return auth.error;

  try {
    const body = patchIngredientSchema.parse(await request.json());
    const supabase = getSupabaseAdmin();

    if (body.action === 'toggle_status') {
      const { data, error } = await supabase
        .from('ingredients')
        .update({
          status: body.active ? 'active' : 'inactive',
          updated_at: new Date().toISOString(),
        })
        .eq('id', body.id)
        .select('*')
        .single();

      if (error) return jsonError(error, 'Không thể cập nhật trạng thái nguyên liệu.', 400);
      return NextResponse.json({
        ingredient: mapIngredientRow(data as Record<string, unknown>),
      });
    }

    if (body.name) {
      const { data: existing } = await supabase
        .from('ingredients')
        .select('id, name')
        .ilike('name', body.name);
      if (
        (existing ?? []).some(
          (e) =>
            e.id !== body.id &&
            e.name.trim().toLowerCase() === body.name!.toLowerCase()
        )
      ) {
        return NextResponse.json(
          { error: `Nguyên liệu "${body.name}" đã tồn tại.` },
          { status: 400 }
        );
      }
    }

    const patch: Record<string, unknown> = {
      updated_at: new Date().toISOString(),
    };
    if (body.name !== undefined) patch.name = body.name;
    if (body.category !== undefined) patch.category = body.category;
    if (body.unit !== undefined) patch.unit = body.unit;
    if (body.min_stock !== undefined) patch.min_stock = roundQty(body.min_stock);
    if (body.is_line_item !== undefined) patch.is_line_item = body.is_line_item;

    const { data, error } = await supabase
      .from('ingredients')
      .update(patch)
      .eq('id', body.id)
      .select('*')
      .single();

    if (error) return jsonError(error, 'Không thể cập nhật nguyên liệu.', 400);
    return NextResponse.json({
      ingredient: mapIngredientRow(data as Record<string, unknown>),
    });
  } catch (err) {
    return jsonError(err, 'Không thể cập nhật nguyên liệu.', 400);
  }
}
