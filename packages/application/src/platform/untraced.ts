import { operations } from "../operations";
/** Health probes from load balancers and uptime monitors are frequent and carry no diagnostic value; they are never traced. */
export const untracedOperations = operations.filter(
  (operation) => operation.protocol === "health",
);
export const isUntracedOperation = (id: string) =>
  untracedOperations.some((operation) => operation.id === id);
