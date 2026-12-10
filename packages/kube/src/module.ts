import { defineModule } from "@kedalion/core";
import { kubeLogs } from "./logs";
import { kubeProxy } from "./proxy";
import { kubeTools } from "./tools";

export const kubeModule = defineModule({
  id: "kube",
  tools: kubeTools,
  onQuit() {
    kubeProxy.stopAll();
    kubeLogs.stopAll();
  },
});
