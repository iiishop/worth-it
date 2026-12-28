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
export interface ImageLabel {
  label: string;
  confidence: number;
}
export type RecognitionMode = "order_screenshot" | "product_photo";
export interface OcrResult {
  ocrComplete?: boolean;
  lines: OcrLine[];
  imageLabels?: ImageLabel[];
  imageWidth: number;
  imageHeight: number;
}
export type OrderCategoryId =
  "digital" | "clothes" | "home" | "peripheral" | "daily" | "hobby" | "other";

export interface OrderScreenshotParseResult {
  thumbnailAnchor?: ThumbnailAnchor | null;
  candidates?: OrderCandidate[];
  selectedCandidateIndex?: number;
  parserSource?: "jd" | "xianyu" | "taobao" | "pdd" | "generic";
  paymentCandidates?: string[];
  itemKind?: "instant";
  occurredTime?: string;
  quickPreset?: import("../domain/model").QuickPreset;
  suggestedTags?: string[];
  reviewReason: import("./orderScope").ReviewReason | null;
  recognitionMode: RecognitionMode;
  imageLabels: ImageLabel[]; // filtered summary only
  name: string | null;
  titleTruncated: boolean;
  purchasePriceCents: number | null;
  /** Unit of the selected order amount in hundredths, when established. */
  priceCurrency?: "CNY" | "JPY";
  purchaseDate: string | null;
  channel: string | null;
  storeName: string | null;
  suggestedCategoryId: OrderCategoryId | null;
  skuSpec: string | null;
  orderTotalCents?: number;
  reviewCropBox?: NormalizedBox;
  thumbnailCropBox: NormalizedBox | null;
  confidence: number; // 0..1
  warnings: string[]; // fixed codes only, including "partial"
  sourceEngine: "ocr";
  modelHints: string[]; // thumbnail OCR clues, never appended to the title
}

// parseOrderScreenshot(input: OcrResult) in orderScreenshotParser.ts
// Reject sensitive text via isPrivateOrderText(text: string)
// exported by orderScreenshotPrivacy.ts before returning any free text.

export interface ThumbnailAnchor {
  textBox: NormalizedBox;
  upperBoundY: number;
  lowerBoundY: number;
  side: "left" | "right";
  excludeBoxes: NormalizedBox[];
}
export interface OrderCandidate {
  name: string;
  titleTruncated: boolean;
  skuSpec: string | null;
  purchasePriceCents: number | null;
  priceCurrency?: "CNY" | "JPY";
  thumbnailAnchor: ThumbnailAnchor | null;
  reviewCropBox?: NormalizedBox;
}
