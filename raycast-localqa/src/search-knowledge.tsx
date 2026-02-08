import {
  Action,
  ActionPanel,
  List,
  Icon,
} from "@raycast/api";
import { useCachedPromise } from "@raycast/utils";
import { useState } from "react";
import { search } from "./api/client.js";
import { handleError } from "./utils/errors.js";
import type { SearchResult } from "./types/index.js";

function resultToMarkdown(r: SearchResult): string {
  const lang = r.path.split(".").pop() ?? "";
  return `### ${r.path}:${r.startLine}-${r.endLine}\n\nScore: **${(r.score * 100).toFixed(0)}%**\n\n\`\`\`${lang}\n${r.snippet}\n\`\`\``;
}

export default function SearchKnowledge() {
  const [query, setQuery] = useState("");

  const { data, isLoading } = useCachedPromise(
    async (q: string) => {
      if (q.length < 2) return [];
      return search(q, 10);
    },
    [query],
    {
      keepPreviousData: true,
      onError: handleError,
    },
  );

  return (
    <List
      isLoading={isLoading}
      searchBarPlaceholder="Search knowledge base..."
      onSearchTextChange={setQuery}
      throttle
      isShowingDetail
    >
      {data && data.length > 0 ? (
        data.map((result, i) => {
          const filename = result.path.split("/").pop() ?? result.path;
          return (
            <List.Item
              key={`${result.path}:${result.startLine}-${i}`}
              icon={Icon.Document}
              title={filename}
              subtitle={`L${result.startLine}-${result.endLine}`}
              accessories={[
                { text: `${(result.score * 100).toFixed(0)}%` },
              ]}
              detail={
                <List.Item.Detail
                  markdown={resultToMarkdown(result)}
                />
              }
              actions={
                <ActionPanel>
                  <Action.CopyToClipboard
                    title="Copy Snippet"
                    content={result.snippet}
                  />
                  <Action.Open
                    title="Open in Editor"
                    target={result.path}
                  />
                  <Action.CopyToClipboard
                    title="Copy File Path"
                    content={result.path}
                    shortcut={{ modifiers: ["cmd", "shift"], key: "c" }}
                  />
                </ActionPanel>
              }
            />
          );
        })
      ) : query.length >= 2 && !isLoading ? (
        <List.EmptyView
          icon={Icon.MagnifyingGlass}
          title="No Results"
          description="Try a different search query"
        />
      ) : (
        <List.EmptyView
          icon={Icon.MagnifyingGlass}
          title="Search Your Knowledge Base"
          description="Type at least 2 characters to search"
        />
      )}
    </List>
  );
}
