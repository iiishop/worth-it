// Coordinates are fractions of the original image, measured from top left.
export interface NormalizedBox {
  x: number;
  y: number;
  width: number;
  height: number;
}
export interface OcrLine {
  text: string;
  box: NormalizedBox;
}
export interface OcrResult {
  lines: OcrLine[];
  imageWidth: number;
  imageHeight: number;
}
export type OrderCategoryId =
  | "digital"
  | "clothes"
  | "home"
  | "peripheral"
  | "daily"
  | "hobby"
  | "other";

export interface OrderScreenshotParseResult {
  name: string | null;
  titleTruncated: boolean;
  purchasePriceCents: number | null;
  purchaseDate: string | null;
  channel: string | null;
  storeName: string | null;
  suggestedCategoryId: OrderCategoryId | null;
  skuSpec: string | null;
  thumbnailCropBox: NormalizedBox | null;
  confidence: number; // 0..1
  warnings: string[]; // fixed codes only, including "partial"
  sourceEngine: "ocr" | "vision";
}

// parseOrderScreenshot(input: OcrResult) in orderScreenshotParser.ts
// Both engines reject sensitive text via isPrivateOrderText(text: string)
// exported by orderScreenshotPrivacy.ts before returning any free text.
