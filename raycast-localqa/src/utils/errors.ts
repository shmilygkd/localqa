import { showToast, Toast } from "@raycast/api";

export async function handleError(error: unknown): Promise<void> {
  const message =
    error instanceof Error ? error.message : String(error);

  if (
    message.includes("ECONNREFUSED") ||
    message.includes("fetch failed")
  ) {
    await showToast({
      style: Toast.Style.Failure,
      title: "LocalQA Server Not Running",
      message: "Start with: npx tsx src/index.ts serve",
    });
    return;
  }

  await showToast({
    style: Toast.Style.Failure,
    title: "Error",
    message,
  });
}
