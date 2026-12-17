// The only map from job name to handler (ARCHITECTURE 14.2). Fixed import paths, never built from input.
import type { JobHandler } from "./context";
import { decideHandler as decide, decideIntradayHandler as decideIntraday } from "./handlers/decide";
import { emailIntakeHandler as emailIntake } from "./handlers/email-intake";
import { executeHandler as execute } from "./handlers/execute";
import { finalCheckHandler as finalCheck } from "./handlers/final-check";
import { monitorHandler as monitor } from "./handlers/monitor";
import { postcloseHandler as postclose } from "./handlers/postclose";
import { sendReportHandler as sendReport } from "./handlers/send-report";
import { sweepHandler as sweep } from "./handlers/sweep";
import type { JobName } from "./types";

export const JOB_HANDLERS: Record<JobName, JobHandler> = {
  "email-intake": emailIntake, decide, "decide-intraday": decideIntraday, "send-report": sendReport, execute, monitor, sweep, "final-check": finalCheck, postclose,
};
