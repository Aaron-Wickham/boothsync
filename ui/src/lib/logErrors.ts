/** What nothing caught, written to the console with the screen it happened on: a press or a timer that throws is seen by no crash screen. Returns what stops it. */
export function logErrors(): () => void {
  const where = () => `on ${window.location.pathname}`;
  const onError = (e: ErrorEvent) => console.error(`BoothSync: an error ${where()}`, e.error ?? e.message);
  const onRejection = (e: PromiseRejectionEvent) => console.error(`BoothSync: a promise failed ${where()}`, e.reason);
  window.addEventListener("error", onError);
  window.addEventListener("unhandledrejection", onRejection);
  return () => {
    window.removeEventListener("error", onError);
    window.removeEventListener("unhandledrejection", onRejection);
  };
}
