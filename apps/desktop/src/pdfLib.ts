// Entry of the on-demand PDF renderer (pdf-lib.js, global name __ocPdf).
// The worker code is bundled in and handed over through globalThis.pdfjsWorker, so pdf.js runs it in the page: a separate worker file
// cannot be started from the app's file:// page.
import * as pdfjs from "pdfjs-dist";
// @ts-expect-error The worker build ships no type declarations.
import { WorkerMessageHandler } from "pdfjs-dist/build/pdf.worker.min.mjs";
(globalThis as unknown as { pdfjsWorker: unknown }).pdfjsWorker = { WorkerMessageHandler };
export default pdfjs;
