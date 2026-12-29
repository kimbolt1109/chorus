import { IconButton } from "@/ui/controls/IconButton";

import { ownWords } from "./ownWords";
import { useRemember } from "./RememberContext";
import "./Facts.css";

/** Next to a message of the owner: offers to keep what it says as a fact of the project. */
export function RememberButton({ message }: { message: string }) {
  const remember = useRemember();
  const words = remember === null ? "" : ownWords(message);
  if (remember === null || words === "") return null;
  return (
    <IconButton
      icon="pin"
      label="Remember this"
      title="Remember this"
      className="remember"
      onClick={() => remember(words)}
    />
  );
}
