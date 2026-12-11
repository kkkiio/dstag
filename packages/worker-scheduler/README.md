# Worker Scheduler

Worker assignment scheduler core for dstag.

## Usage

```ts
import { WorkerScheduler } from "@dstag/worker-scheduler"

const schedulerLayer = WorkerScheduler.layer({
  pollInterval: "10 seconds"
})
```
