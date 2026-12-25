// oxlint-disable import/no-default-export -- Isolated loopback Worker for the D1 rehearsal.
import worker, { serveCellar, type CellarBindings } from "../index.ts";
import type { LabelReader } from "../cellar-reading.ts";
import { CellarReadingWorkflow } from "../cellar-reading-workflow.ts";
import { labelExtractionFixture } from "../../test/label-extraction.ts";
// No provider token or external inference is used in this trial.
export class TrialReading extends CellarReadingWorkflow {
  protected override readonly read: LabelReader = async (images) => {
    if (this.env.CF_AIG_TOKEN !== undefined || images.length === 0)
      throw new Error("Unexpected trial input");
    return {
      model: "local-fixture",
      extractorId: "synthetic",
      result: {
        ...labelExtractionFixture(),
        raw_text_by_image: images.map((_, i) => ({
          image_index: i + 1,
          text: i === 0 ? "Producer Reserve\n2020" : "Estate Red",
          notes: [],
        })),
        subjects: [
          {
            name: "Producer Reserve 2020",
            uncertainties: [],
            regions: [{ image_index: 1, x: 1, y: 2, width: 45, height: 94 }],
          },
          ...(images.length > 1
            ? [
                {
                  name: "Estate Red",
                  uncertainties: ["Year obscured"],
                  regions: [
                    { image_index: 2, x: 51, y: 2, width: 30, height: 40 },
                    { image_index: 2, x: 51, y: 2, width: 47, height: 94 },
                  ],
                },
              ]
            : []),
        ],
      },
    };
  };
}
export default {
  scheduled: worker.scheduled,
  async fetch(request: Request, env: CellarBindings): Promise<Response> {
    if (new URL(request.url).hostname !== "127.0.0.1") return new Response(null, { status: 403 });
    return serveCellar(request, env);
  },
};
