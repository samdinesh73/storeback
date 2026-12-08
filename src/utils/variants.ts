export interface SelectedVariantOption {
  key: string;
  value: string;
  variantId?: number | null;
}

export interface VariantLike {
  id: number;
  name: string;
  attributes?: unknown;
  imageUrl?: string | null;
  stock?: number;
  isActive?: boolean;
}

/**
 * Normalizes a persisted or request-supplied selectedOptions payload.
 * Falls back to the single variant's attributes/name for legacy cart items.
 */
export function normalizeSelectedOptions(
  raw: unknown,
  fallbackVariant?: VariantLike | null
): SelectedVariantOption[] {
  if (Array.isArray(raw)) {
    const parsed: SelectedVariantOption[] = raw
      .map((entry): SelectedVariantOption | null => {
        if (!entry || typeof entry !== 'object') return null;
        const record = entry as Record<string, unknown>;
        const key = String(record.key ?? '').trim();
        const value = String(record.value ?? '').trim();
        const vid =
          record.variantId !== undefined && record.variantId !== null
            ? Number(record.variantId)
            : null;
        if (!key || !value) return null;
        return {
          key,
          value,
          variantId: vid && Number.isInteger(vid) && vid > 0 ? vid : null,
        };
      })
      .filter((x): x is SelectedVariantOption => x !== null);

    if (parsed.length > 0) return parsed;
  }

  if (fallbackVariant) {
    if (
      fallbackVariant.attributes &&
      typeof fallbackVariant.attributes === 'object' &&
      !Array.isArray(fallbackVariant.attributes)
    ) {
      const entries = Object.entries(fallbackVariant.attributes as Record<string, unknown>)
        .map(([k, v]) => ({
          key: String(k).trim(),
          value: String(v ?? '').trim(),
          variantId: fallbackVariant.id,
        }))
        .filter((e) => e.key && e.value);
      if (entries.length > 0) return entries;
    }
    return [{ key: 'Option', value: fallbackVariant.name, variantId: fallbackVariant.id }];
  }

  return [];
}

/**
 * Builds a deterministic, order-independent unique key for one or more selected variant IDs.
 */
export function buildVariantKey(
  variantId?: number | null,
  selectedOptions?: SelectedVariantOption[],
  variantIds?: number[],
  explicitKey?: string | null
): string {
  const allIds = new Set<number>();
  if (variantId && Number.isInteger(variantId) && variantId > 0) {
    allIds.add(variantId);
  }
  for (const id of variantIds ?? []) {
    if (Number.isInteger(id) && id > 0) {
      allIds.add(id);
    }
  }
  for (const opt of selectedOptions ?? []) {
    if (opt.variantId && Number.isInteger(opt.variantId) && opt.variantId > 0) {
      allIds.add(opt.variantId);
    }
  }

  if (allIds.size > 0) {
    return Array.from(allIds)
      .sort((a, b) => a - b)
      .join('-');
  }

  const trimmed = explicitKey?.trim();
  if (trimmed && trimmed.length <= 120) {
    return trimmed;
  }

  return 'default';
}

export function formatSelectedOptionsLabel(
  options: SelectedVariantOption[],
  fallbackName?: string | null
): string | null {
  if (options.length > 0) {
    return options.map((o) => `${o.key}: ${o.value}`).join(', ');
  }
  return fallbackName ?? null;
}

/**
 * Collects unique active variant IDs referenced by a cart line.
 */
export function collectLineVariantIds(
  primaryVariantId?: number | null,
  selectedOptions: SelectedVariantOption[] = []
): number[] {
  const ids = new Set<number>();
  if (primaryVariantId && primaryVariantId > 0) {
    ids.add(primaryVariantId);
  }
  for (const opt of selectedOptions) {
    if (opt.variantId && opt.variantId > 0) {
      ids.add(opt.variantId);
    }
  }
  return Array.from(ids);
}

/**
 * Resolves the best display image for a cart/order line across primary and auxiliary selected variants.
 */
export function resolveLineVariantImage(
  primaryVariant: VariantLike | null | undefined,
  selectedOptions: SelectedVariantOption[],
  productVariants: VariantLike[],
  fallbackProductImage: string
): string {
  if (primaryVariant?.imageUrl) {
    return primaryVariant.imageUrl;
  }
  for (const opt of selectedOptions) {
    if (!opt.variantId) continue;
    const match = productVariants.find((v) => v.id === opt.variantId);
    if (match?.imageUrl) {
      return match.imageUrl;
    }
  }
  return fallbackProductImage;
}
