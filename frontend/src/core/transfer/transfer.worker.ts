import type { TransferWorkerRequest, TransferWorkerResponse } from "./computeProtocol";
import { TransferWorkerRuntime } from "./transferWorkerRuntime";

interface WorkerScope {
  onmessage: ((event: MessageEvent<TransferWorkerRequest>) => void) | null;
  postMessage(message: TransferWorkerResponse, transfer?: Transferable[]): void;
}

const scope = globalThis as unknown as WorkerScope;
const runtime = new TransferWorkerRuntime();

scope.onmessage = (event) => {
  const request = event.data;
  void runtime.handle(request).then(({ result, transfer }) => {
    scope.postMessage({ id: request.id, ok: true, result }, transfer);
  }).catch((reason) => {
    scope.postMessage({
      id: request.id,
      ok: false,
      errorName: reason instanceof DOMException ? reason.name : "Error",
      errorMessage: reason instanceof Error ? reason.message : String(reason),
    });
  });
};

