import { NextRequest, NextResponse } from "next/server";
import { apiError, dbError } from "@/lib/errors";
import { adminClient } from "@/lib/supabase/admin";
import { getAuthedUser } from "@/lib/supabase/authServer";

function admin(actorId?: string | null) {
  return adminClient(actorId);
}

async function requireAdmin(req: NextRequest) {
  const authedUser = await getAuthedUser(req);
  if (!authedUser || authedUser.role !== "admin") return null;
  return authedUser;
}

export async function POST(req: NextRequest) {
  try {
    if (!(await requireAdmin(req))) return NextResponse.json({ error: "אין הרשאה" }, { status: 403 });

    const body = await req.json();
    const { phones, ...customerData } = body;

    const { data: customer, error } = await admin()
      .from("customers")
      .insert({ ...customerData, status: "active" })
      .select()
      .single();

    if (error) return await dbError(error, "api/customers", 400);

    if (phones?.length) {
      const validPhones = phones.filter((p: any) => p.phone?.trim());
      if (validPhones.length > 0) {
        await admin().from("customer_phones").insert(
          validPhones.map((p: any) => ({ customer_id: customer.id, phone: p.phone, label: p.label || null }))
        );
      }
    }

    return NextResponse.json({ data: customer });
  } catch (e: any) {
    return await apiError(e, "api/customers");
  }
}

export async function PATCH(req: NextRequest) {
  try {
    if (!(await requireAdmin(req))) return NextResponse.json({ error: "אין הרשאה" }, { status: 403 });

    const body = await req.json();
    const { id, phones, ...customerData } = body;
    if (!id) return NextResponse.json({ error: "חסר id" }, { status: 400 });

    const { error } = await admin().from("customers").update(customerData).eq("id", id);
    if (error) return await dbError(error, "api/customers", 400);

    // Replace phones
    if (phones !== undefined) {
      await admin().from("customer_phones").delete().eq("customer_id", id);
      const validPhones = (phones || []).filter((p: any) => p.phone?.trim());
      if (validPhones.length > 0) {
        await admin().from("customer_phones").insert(
          validPhones.map((p: any) => ({ customer_id: id, phone: p.phone, label: p.label || null }))
        );
      }
    }

    return NextResponse.json({ ok: true });
  } catch (e: any) {
    return await apiError(e, "api/customers");
  }
}

export async function DELETE(req: NextRequest) {
  try {
    if (!(await requireAdmin(req))) return NextResponse.json({ error: "אין הרשאה" }, { status: 403 });

    const { searchParams } = new URL(req.url);
    const id = searchParams.get("id");
    if (!id) return NextResponse.json({ error: "חסר id" }, { status: 400 });

    const { error } = await admin().from("customers").update({ status: "inactive" }).eq("id", id);
    if (error) return await dbError(error, "api/customers", 400);

    return NextResponse.json({ ok: true });
  } catch (e: any) {
    return await apiError(e, "api/customers");
  }
}
