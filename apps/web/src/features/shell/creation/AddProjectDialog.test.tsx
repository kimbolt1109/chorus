import { ConflictError, type FolderSearchResult } from "@chorus/core";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AddProjectDialog } from "./AddProjectDialog";
import { deferred, mountWithFolders } from "./folderPicker.fixtures";

afterEach(() => {
  cleanup();
});

const input = () => screen.getByRole("combobox", { name: "Project folder" }) as HTMLInputElement;
const nameInput = () => screen.getByRole("textbox", { name: "Name" }) as HTMLInputElement;
const submit = () => screen.getByRole("button", { name: "Add project" }) as HTMLButtonElement;

function open(handlers: Parameters<typeof mountWithFolders>[1] = {}) {
  const close = vi.fn();
  const rig = mountWithFolders(<AddProjectDialog close={close} />, handlers);
  return { ...rig, close, user: userEvent.setup() };
}

describe("the folder combobox", () => {
  it("shows the places to start from when the box is empty", async () => {
    const { user } = open();
    await user.click(input());
    const list = await screen.findByRole("listbox", { name: "Folders" });
    const names = within(list)
      .getAllByRole("option")
      .map((option) => option.textContent);
    expect(names[0]).toContain("work");
    expect(names.join(" ")).toContain("Downloads");
    expect(screen.getByText("Where your projects live")).toBeTruthy();
    expect(screen.getByText("Places")).toBeTruthy();
    expect(input().getAttribute("aria-expanded")).toBe("true");
  });

  it("searches for a word once typing pauses and lists name, parent and badges", async () => {
    const { user, callsTo } = open();
    await user.type(input(), "recipe");
    const option = await screen.findByRole("option", { name: /recipe-box/ });
    expect(option.textContent).toContain("C:\\Side projects");
    expect(option.textContent).toContain("Git");
    expect(callsTo("folders.search")).toHaveLength(1);
    expect(callsTo("folders.search")[0]?.params).toEqual({ query: "recipe", limit: 20 });
  });

  it("takes the top hit on Enter, fills the name and lets the project be added", async () => {
    const { user, callsTo, close } = open();
    expect(submit().disabled).toBe(true);
    await user.type(input(), "recipe");
    await screen.findByRole("option", { name: /recipe-box/ });
    await user.keyboard("{Enter}");
    expect(input().value).toBe("C:\\Side projects\\recipe-box");
    expect(nameInput().value).toBe("recipe-box");
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(submit().disabled).toBe(false);

    await user.click(submit());
    await waitFor(() => expect(close).toHaveBeenCalled());
    expect(callsTo("projects.add")[0]?.params).toEqual({
      path: "C:\\Side projects\\recipe-box",
      name: "recipe-box",
    });
  });

  it("ignores a slow answer to older text", async () => {
    const slow = deferred<FolderSearchResult>();
    const hit = (name: string) => ({
      name,
      path: `C:\\x\\${name}`,
      parent: "C:\\x",
      isGitRepo: false,
      isProject: false,
      score: 50,
    });
    let calls = 0;
    const { user } = open({
      "folders.search": () => {
        calls += 1;
        return calls === 1
          ? slow.promise
          : { hits: [hit("fresh-answer")], partial: false, tookMs: 1 };
      },
    });
    await user.type(input(), "aa");
    await waitFor(() => expect(calls).toBe(1));
    await user.type(input(), "b");
    await screen.findByRole("option", { name: /fresh-answer/ });
    slow.resolve({ hits: [hit("stale-answer")], partial: false, tookMs: 1 });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByRole("option", { name: /stale-answer/ })).toBeNull();
    expect(screen.getByRole("option", { name: /fresh-answer/ })).toBeTruthy();
  });

  it("says when a quick look did not cover everything", async () => {
    const { user } = open({
      "folders.search": () => ({ hits: [], partial: true, tookMs: 1200 }),
    });
    await user.type(input(), "zzz");
    expect(await screen.findByText(/A quick look at your usual places/)).toBeTruthy();
  });

  it("lists the subfolders that complete a typed path", async () => {
    const { user, callsTo } = open();
    await user.type(input(), "C:\\Side projects\\re");
    expect(await screen.findByRole("option", { name: /recipe-box/ })).toBeTruthy();
    expect(screen.queryByRole("option", { name: /photo-sorter/ })).toBeNull();
    expect(callsTo("folders.browse").at(-1)?.params).toEqual({
      path: "C:\\Side projects\\",
      prefix: "re",
      limit: 50,
    });
  });

  it("completes a single match in full with Tab, and the shared start of several", async () => {
    const { user } = open();
    await user.type(input(), "C:\\Side projects\\ph");
    await screen.findByRole("option", { name: /photo-sorter/ });
    await user.keyboard("{Tab}");
    expect(input().value).toBe("C:\\Side projects\\photo-sorter\\");
    expect(document.activeElement).toBe(input());

    await user.clear(input());
    await user.type(input(), "~\\code\\w");
    await waitFor(() => expect(screen.getAllByRole("option")).toHaveLength(2));
    await user.keyboard("{Tab}");
    expect(input().value).toBe("~\\code\\wiki-");
  });

  it("moves with the arrow keys, picks with Enter and goes on into the folder", async () => {
    const { user } = open();
    await user.type(input(), "C:\\Side projects\\");
    await screen.findByRole("option", { name: /garden-notes/ });
    await user.keyboard("{ArrowDown}");
    const first = screen.getAllByRole("option")[0];
    expect(first?.getAttribute("aria-selected")).toBe("true");
    expect(input().getAttribute("aria-activedescendant")).toBe(first?.id);
    await user.keyboard("{ArrowDown}{ArrowUp}{Enter}");
    expect(input().value).toBe("C:\\Side projects\\garden-notes\\");
  });

  it("closes the list on Escape without closing the dialog", async () => {
    const { user, close } = open();
    await user.type(input(), "C:\\work\\");
    await screen.findByRole("option", { name: /chorus/ });
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(close).not.toHaveBeenCalled();
  });

  it("shows the server's reason when a typed folder does not exist", async () => {
    const { user } = open();
    await user.type(input(), "C:\\nope\\x");
    expect(await screen.findByText(/Folder not found/)).toBeTruthy();
  });

  it("still takes a typed path when this device may not browse", async () => {
    const refuse = () => {
      throw new ConflictError("Only the host session can browse folders");
    };
    const { user, callsTo, close } = open({
      "folders.browse": refuse,
      "folders.search": refuse,
    });
    await user.type(input(), "C:\\work\\sandbox");
    expect(await screen.findByText("Only the host session can browse folders")).toBeTruthy();
    await user.click(submit());
    await waitFor(() => expect(close).toHaveBeenCalled());
    expect(callsTo("projects.add")[0]?.params).toEqual({
      path: "C:\\work\\sandbox",
      name: "sandbox",
    });
  });
});

describe("adding the project", () => {
  it("blocks a folder that is already a project and says so", async () => {
    const { user, shell } = open();
    const existing = shell.projects[0];
    if (existing === undefined) throw new Error("No demo project");
    await user.type(input(), existing.path.replace(/\//g, "\\"));
    expect(await screen.findByText(/already a project/i)).toBeTruthy();
    expect(submit().disabled).toBe(true);
    expect(input().getAttribute("aria-invalid")).toBe("true");
  });

  it("keeps a name the owner typed when the folder changes", async () => {
    const { user, callsTo, close } = open();
    await user.type(input(), "C:\\work\\sandbox");
    expect(nameInput().value).toBe("sandbox");
    await user.clear(nameInput());
    await user.type(nameInput(), "My sandbox");
    await user.clear(input());
    await user.type(input(), "C:\\work\\scratch");
    expect(nameInput().value).toBe("My sandbox");
    await user.click(submit());
    await waitFor(() => expect(close).toHaveBeenCalled());
    expect(callsTo("projects.add")[0]?.params).toEqual({
      path: "C:\\work\\scratch",
      name: "My sandbox",
    });
  });

  it("asks the server where ~ is before adding", async () => {
    const { user, callsTo, close } = open();
    await user.type(input(), "~\\code\\wiki-tools");
    await user.click(submit());
    await waitFor(() => expect(close).toHaveBeenCalled());
    expect(callsTo("folders.browse").at(-1)?.params).toEqual({
      path: "~\\code\\wiki-tools",
      limit: 1,
    });
    expect(callsTo("projects.add")[0]?.params).toEqual({
      path: "C:\\Users\\you\\code\\wiki-tools",
      name: "wiki-tools",
    });
  });

  it("shows an error from the server inline and stays open", async () => {
    const { user, close } = open({
      "projects.add": () => {
        throw new Error('Directory does not exist: "C:\\work\\sandbox"');
      },
    });
    await user.type(input(), "C:\\work\\sandbox");
    await user.click(submit());
    expect((await screen.findByRole("alert")).textContent).toContain("Directory does not exist");
    expect(close).not.toHaveBeenCalled();
  });
});

describe("the browse panel", () => {
  it("opens on the places, drills in, and hands the chosen folder back", async () => {
    const { user } = open();
    await user.click(screen.getByRole("button", { name: "Browse folders" }));
    expect(await screen.findByRole("button", { name: /Side projects/ })).toBeTruthy();
    expect(screen.getByRole("navigation", { name: "Current folder" })).toBeTruthy();
    expect(
      (screen.getByRole("button", { name: "Use this folder" }) as HTMLButtonElement).disabled,
    ).toBe(true);

    await user.click(screen.getByRole("button", { name: /Side projects/ }));
    const crumbs = screen.getByRole("navigation", { name: "Current folder" });
    await waitFor(() => expect(within(crumbs).getByText("Side projects")).toBeTruthy());
    expect(await screen.findByRole("button", { name: /recipe-box/ })).toBeTruthy();

    await user.click(screen.getByRole("button", { name: /recipe-box/ }));
    await waitFor(() =>
      expect(within(crumbs).getByText("recipe-box").getAttribute("aria-current")).toBe("location"),
    );
    await user.click(screen.getByRole("button", { name: "Use this folder" }));

    expect(input().value).toBe("C:\\Side projects\\recipe-box");
    expect(nameInput().value).toBe("recipe-box");
    expect(document.activeElement).toBe(input());
  });

  it("climbs back through the breadcrumb", async () => {
    const { user } = open();
    await user.type(input(), "C:\\Side projects\\recipe-box");
    await user.click(screen.getByRole("button", { name: "Browse folders" }));
    const crumbs = screen.getByRole("navigation", { name: "Current folder" });
    await waitFor(() =>
      expect(within(crumbs).getByText("recipe-box").getAttribute("aria-current")).toBe("location"),
    );
    await user.click(within(crumbs).getByRole("button", { name: "Side projects" }));
    expect(await screen.findByRole("button", { name: /garden-notes/ })).toBeTruthy();
    await user.click(within(crumbs).getByRole("button", { name: "Places" }));
    expect(await screen.findByRole("button", { name: /Downloads/ })).toBeTruthy();
  });

  it("refuses to use a folder that is already a project", async () => {
    const { user } = open();
    await user.click(screen.getByRole("button", { name: "Browse folders" }));
    await user.click(await screen.findByRole("button", { name: /work/ }));
    await user.click(await screen.findByRole("button", { name: /chorus/ }));
    await screen.findByText("This folder is already a project.");
    expect(
      (screen.getByRole("button", { name: "Use this folder" }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it("marks Git repositories and folders already added in the list", async () => {
    const { user } = open();
    await user.type(input(), "C:\\work");
    await user.click(screen.getByRole("button", { name: "Browse folders" }));
    const chorus = await screen.findByRole("button", { name: /chorus/ });
    expect(chorus.textContent).toContain("Git");
    expect(chorus.textContent).toContain("Already added");
    const scratch = screen.getByRole("button", { name: /scratch/ });
    expect(scratch.textContent).not.toContain("Git");
  });

  it("moves between folders with the arrow keys and goes up with Backspace", async () => {
    const { user } = open();
    await user.type(input(), "C:\\work");
    await user.click(screen.getByRole("button", { name: "Browse folders" }));
    const first = await screen.findByRole("button", { name: /chorus/ });
    first.focus();
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement?.textContent).toContain("harbor-site");
    await user.keyboard("{End}");
    expect(document.activeElement?.textContent).toContain("scratch");
    await user.keyboard("{Home}");
    expect(document.activeElement?.textContent).toContain("chorus");
    await user.keyboard("{Backspace}");
    const crumbs = screen.getByRole("navigation", { name: "Current folder" });
    await waitFor(() =>
      expect(within(crumbs).getByText("C:").getAttribute("aria-current")).toBe("location"),
    );
    const folders = await screen.findByRole("group", { name: "Folders" });
    expect(within(folders).getByRole("button", { name: /Side projects/ })).toBeTruthy();
  });

  it("goes back to the form on Escape or Back, keeping what was typed", async () => {
    const { user, close } = open();
    await user.type(input(), "C:\\work\\sandbox");
    await user.click(screen.getByRole("button", { name: "Browse folders" }));
    await screen.findByRole("button", { name: "Use this folder" });
    await user.keyboard("{Escape}");
    expect(close).not.toHaveBeenCalled();
    expect(input().value).toBe("C:\\work\\sandbox");

    await user.click(screen.getByRole("button", { name: "Browse folders" }));
    await user.click(await screen.findByRole("button", { name: "Back" }));
    expect(input().value).toBe("C:\\work\\sandbox");
  });

  it("falls back to the places with the reason when the typed folder cannot be opened", async () => {
    const { user } = open();
    await user.type(input(), "C:\\gone\\folder");
    await user.click(screen.getByRole("button", { name: "Browse folders" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Folder not found");
    expect(await screen.findByRole("button", { name: /Downloads/ })).toBeTruthy();
  });
});
