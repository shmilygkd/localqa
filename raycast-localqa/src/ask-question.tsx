import {
  Action,
  ActionPanel,
  Detail,
  Form,
  Icon,
  showToast,
  Toast,
  useNavigation,
  LaunchProps,
} from "@raycast/api";
import { useState, useCallback } from "react";
import { chat, chatStream, clearChat } from "./api/client.js";
import { handleError } from "./utils/errors.js";

function AnswerView({ question }: { question: string }) {
  const [answer, setAnswer] = useState("");
  const [isLoading, setIsLoading] = useState(true);
  const { pop } = useNavigation();

  const doQuery = useCallback(async () => {
    setIsLoading(true);
    setAnswer("");
    try {
      let accumulated = "";
      const full = await chatStream(question, (chunk) => {
        accumulated += chunk;
        setAnswer(accumulated);
      });
      setAnswer(full || accumulated);
    } catch (streamErr) {
      // Fallback to non-streaming
      try {
        const response = await chat(question);
        setAnswer(response);
      } catch (err) {
        await handleError(err);
      }
    } finally {
      setIsLoading(false);
    }
  }, [question]);

  // Trigger query on mount
  useState(() => {
    doQuery();
  });

  const markdown = answer
    ? `## Q: ${question}\n\n${answer}`
    : `## Q: ${question}\n\n*Thinking...*`;

  return (
    <Detail
      isLoading={isLoading}
      markdown={markdown}
      actions={
        <ActionPanel>
          <Action.CopyToClipboard
            title="Copy Answer"
            content={answer}
          />
          <Action
            title="Ask Another Question"
            icon={Icon.Plus}
            onAction={pop}
            shortcut={{ modifiers: ["cmd"], key: "n" }}
          />
          <Action
            title="Clear Chat History"
            icon={Icon.Trash}
            onAction={async () => {
              try {
                await clearChat();
                await showToast({
                  style: Toast.Style.Success,
                  title: "Chat history cleared",
                });
              } catch (err) {
                await handleError(err);
              }
            }}
            shortcut={{ modifiers: ["cmd", "shift"], key: "delete" }}
          />
        </ActionPanel>
      }
    />
  );
}

export default function AskQuestion(
  props: LaunchProps<{ arguments: { question?: string } }>,
) {
  const { push } = useNavigation();
  const argQuestion = props.arguments?.question;

  // If question provided via argument, go directly to answer
  if (argQuestion && argQuestion.trim().length > 0) {
    return <AnswerView question={argQuestion.trim()} />;
  }

  return (
    <Form
      actions={
        <ActionPanel>
          <Action.SubmitForm
            title="Ask"
            icon={Icon.QuestionMark}
            onSubmit={(values: { question: string }) => {
              const q = values.question.trim();
              if (q.length === 0) {
                showToast({
                  style: Toast.Style.Failure,
                  title: "Please enter a question",
                });
                return;
              }
              push(<AnswerView question={q} />);
            }}
          />
        </ActionPanel>
      }
    >
      <Form.TextArea
        id="question"
        title="Question"
        placeholder="Ask anything about your knowledge base..."
        autoFocus
      />
    </Form>
  );
}
