import {
  Action,
  ActionPanel,
  Detail,
  Icon,
} from "@raycast/api";
import { useCachedPromise } from "@raycast/utils";
import { health, status } from "./api/client.js";
import { handleError } from "./utils/errors.js";

export default function CheckStatus() {
  const {
    data,
    isLoading,
    revalidate,
  } = useCachedPromise(
    async () => {
      const [h, s] = await Promise.all([health(), status()]);
      return { health: h, status: s };
    },
    [],
    { onError: handleError },
  );

  let markdown: string;

  if (!data) {
    markdown = isLoading
      ? "*Connecting to LocalQA server...*"
      : "*Could not connect to server.*";
  } else {
    const h = data.health;
    const s = data.status;
    markdown = `# LocalQA Server Status

| Item | Value |
|------|-------|
| Connection | ${h.ok ? "Connected" : "Disconnected"} |
| Chat Model | ${s.chatModel ?? "Not set"} |
| Embedding Model | ${s.embeddingModel} |
| Files Indexed | ${s.filesIndexed} |
| Chunks | ${s.chunkCount} |
| Memories | ${s.memoryCount} |
| File Watching | ${s.watchEnabled ? "Enabled" : "Disabled"} |

### Knowledge Paths
${s.knowledgePaths.length > 0 ? s.knowledgePaths.map((p) => `- \`${p}\``).join("\n") : "*No paths configured*"}

### Loaded Models
${h.models.length > 0 ? h.models.map((m) => `- ${m}`).join("\n") : "*No models loaded*"}
`;
  }

  return (
    <Detail
      isLoading={isLoading}
      markdown={markdown}
      actions={
        <ActionPanel>
          <Action
            title="Refresh"
            icon={Icon.ArrowClockwise}
            onAction={revalidate}
            shortcut={{ modifiers: ["cmd"], key: "r" }}
          />
        </ActionPanel>
      }
    />
  );
}
