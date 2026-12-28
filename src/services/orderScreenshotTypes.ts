import type { Currency } from "../domain/currency";
export interface FieldReview {
  field:
    | "name"
    | "purchasePriceCents"
    | "priceCurrency"
    | "purchaseDate"
    | "discountCents";
  code:
    | "ambiguous_unit"
    | "ambiguous_currency"
    | "conflict"
    | "unpaid"
    | "refunded"
    | "partial_refund"
    | "unallocated"
    | "truncated"
    | "missing";
  reason: string;
  sourceBoxes: NormalizedBox[];
}
export interface OrderEvidence {
  orderTotalCents?: number;
  originalCents?: number;
  discountCents?: number;
  shippingCents?: number;
  originalPaidCents?: number;
  dueCents?: number;
  netCents?: number;
  refundCents?: number;
  paidCents?: number;
  paymentStatus: "paid" | "unknown" | "unpaid" | "refunded" | "partial_refund";
  arithmeticVerified?: boolean;
  sourceBoxes: NormalizedBox[];
}
export interface OrderCandidate {
  storeName?: string | null;
  purchaseDate?: string | null;
  occurredTime?: string;
  evidence?: OrderEvidence;
  name: string;
  purchasePriceCents: number | null;
  priceCurrency?: Currency;
  skuSpec?: string | null;
  sourceBoxes: NormalizedBox[];
  fieldReviews?: FieldReview[];
}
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
  diagnostics?: { stage: string; code: string; elapsedMs?: number };
  imageWidth: number;
  imageHeight: number;
}
export type OrderCategoryId =
  "digital" | "clothes" | "home" | "peripheral" | "daily" | "hobby" | "other";

export interface OrderScreenshotParseResult {
  nonTransaction?: boolean;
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
  priceCurrency?: Currency;
  candidates?: OrderCandidate[];
  /** Zero-based preview of a unique target among parallel offers. */
  selectedCandidateIndex?: number;
  fieldReviews?: FieldReview[];
  evidence?: OrderEvidence;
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
