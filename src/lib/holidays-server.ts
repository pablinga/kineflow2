import { unstable_cache } from "next/cache";
import { getFallbackHolidayDates, parseHolidayRows } from "@/lib/holidays";
import { getSupabaseAdminClient } from "@/lib/supabase-server";

const HOLIDAYS_REVALIDATE_SECONDS = 60 * 60 * 24;

// Lee public.holidays. Si falla tira error: unstable_cache no guarda errores,
// así el respaldo no queda cacheado un día entero.
const readHolidayDates = unstable_cache(
  async () => {
    const admin = getSupabaseAdminClient();

    if (!admin) {
      throw new Error("supabase_not_configured");
    }

    const { data, error } = await admin.from("holidays").select("date");

    if (error) {
      throw new Error(`holidays_read_failed:${error.code ?? "unknown"}`);
    }

    const dates = parseHolidayRows(data);

    if (!dates) {
      throw new Error("holidays_empty");
    }

    return dates;
  },
  ["ar-holidays-v1"],
  { revalidate: HOLIDAYS_REVALIDATE_SECONDS, tags: ["holidays"] },
);

/**
 * Feriados nacionales (YYYY-MM-DD) desde la tabla, con caché de un día.
 * Si la tabla no responde, usa la lista del código (src/lib/holidays.ts).
 */
export async function loadArgentinaHolidayDates(): Promise<string[]> {
  try {
    return await readHolidayDates();
  } catch (error) {
    console.warn("holidays: usando la lista del código", {
      message: error instanceof Error ? error.message : "unknown",
    });
    return getFallbackHolidayDates();
  }
}
