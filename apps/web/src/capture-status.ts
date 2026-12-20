import type { BadgeVariant } from "@astryxdesign/core/Badge";
import type { CaptureResource } from "./inventory-model.ts";

type CaptureStatusMeta = {
  readonly actionable: boolean;
  readonly badge: BadgeVariant;
  readonly deletable: boolean;
  readonly label: string;
};

const captureStatusMeta = {
  uploading: { actionable: false, badge: "teal", deletable: true, label: "Uploading" },
  queued: { actionable: false, badge: "neutral", deletable: false, label: "Queued" },
  extracting: { actionable: false, badge: "teal", deletable: false, label: "Extracting" },
  importing: { actionable: false, badge: "teal", deletable: false, label: "Importing" },
  upload_failed: { actionable: true, badge: "error", deletable: true, label: "Upload failed" },
  needs_review: { actionable: true, badge: "yellow", deletable: true, label: "Review" },
  imported: { actionable: false, badge: "green", deletable: true, label: "Imported" },
  failed: { actionable: true, badge: "error", deletable: true, label: "Failed" },
} satisfies Record<CaptureResource["status"], CaptureStatusMeta>;

export function captureStatus(status: CaptureResource["status"]): CaptureStatusMeta {
  return captureStatusMeta[status];
}
