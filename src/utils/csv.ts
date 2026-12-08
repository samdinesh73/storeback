export function parseCsvRecords(input: string): Record<string, string>[] {
  const clean = input.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    const next = clean[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field.trim());
      field = '';
    } else if (ch === '\r' && next === '\n') {
      row.push(field.trim());
      if (row.some((cell) => cell.length > 0)) rows.push(row);
      row = [];
      field = '';
      i++;
    } else if (ch === '\n' || ch === '\r') {
      row.push(field.trim());
      if (row.some((cell) => cell.length > 0)) rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field.trim());
    if (row.some((cell) => cell.length > 0)) rows.push(row);
  }

  if (rows.length < 2) return [];

  const headers = rows[0].map((h) => h.trim());
  const records: Record<string, string>[] = [];

  for (let r = 1; r < rows.length; r++) {
    const values = rows[r];
    const obj: Record<string, string> = {};
    headers.forEach((header, idx) => {
      if (header) {
        obj[header] = (values[idx] ?? '').trim();
      }
    });
    records.push(obj);
  }

  return records;
}

export const SAMPLE_PRODUCTS_CSV = [
  'name,sku,category,price,compareAtPrice,stock,brand,imageUrl,gallery,description,isFeatured,isActive,variants',
  '"Organic Garlic Roasted Cashews","SNK-501","Snacks & Pantry",349,399,45,"Harvest Co","/images/products/tumbler.svg","/images/products/tumbler.svg","Slow-roasted whole cashews seasoned with toasted garlic and sea salt.",true,true,"Weight:100g:SNK-501-100G:199:20|Weight:250g:SNK-501-250G:349:25"',
  '"Minimalist Ceramic Pour-Over Set","KIT-409","Kitchen & Living",1299,1499,18,"Morningside","/images/products/kettle.svg","/images/products/kettle.svg|/images/products/tumbler.svg","Hand-glazed stoneware dripper paired with matching double-wall server.",false,true,""',
].join('\n');

export function escapeCsvCell(value: unknown): string {
  const str = value === null || value === undefined ? '' : String(value);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export interface ExportableProductRow {
  name: string;
  sku: string;
  categoryName: string;
  price: number;
  compareAtPrice: number | null;
  stock: number;
  brand: string | null;
  imageUrl: string;
  gallery: string[];
  description: string;
  isFeatured: boolean;
  isActive: boolean;
  variants: {
    name: string;
    attributes: Record<string, string> | null;
    sku: string;
    price: number;
    stock: number;
  }[];
}

export function serializeProductsToCsv(products: ExportableProductRow[]): string {
  const header = [
    'name',
    'sku',
    'category',
    'price',
    'compareAtPrice',
    'stock',
    'brand',
    'imageUrl',
    'gallery',
    'description',
    'isFeatured',
    'isActive',
    'variants',
  ].join(',');

  const lines = products.map((p) => {
    const galleryStr = p.gallery.join('|');
    const variantsStr = p.variants
      .map((v) => {
        const attrKey = v.attributes ? Object.keys(v.attributes)[0] ?? 'Option' : 'Option';
        return `${attrKey}:${v.name}:${v.sku}:${v.price}:${v.stock}`;
      })
      .join('|');

    return [
      p.name,
      p.sku,
      p.categoryName,
      p.price,
      p.compareAtPrice ?? '',
      p.stock,
      p.brand ?? '',
      p.imageUrl,
      galleryStr,
      p.description,
      p.isFeatured,
      p.isActive,
      variantsStr,
    ]
      .map(escapeCsvCell)
      .join(',');
  });

  return [header, ...lines].join('\n');
}
