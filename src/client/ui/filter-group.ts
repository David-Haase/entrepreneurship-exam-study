export interface FilterOption {
  readonly value: string;
  readonly label: string;
}

export interface FilterGroup {
  showOptions(options: readonly FilterOption[]): void;
  showSelection(selected: readonly string[]): void;
  onSelectionChange(handler: (selected: string[]) => void): void;
}

function requiredPart<T extends Element>(root: Element, selector: string, ctor: abstract new () => T): T {
  const found = root.querySelector(selector);
  if (found instanceof ctor) return found;
  throw new Error(`Filter group ${root.id} is missing ${selector}`);
}

function optionRow(option: FilterOption): HTMLLabelElement {
  const label = document.createElement("label");
  label.className = "filter-option";
  const box = document.createElement("input");
  box.type = "checkbox";
  box.value = option.value;
  const text = document.createElement("span");
  text.textContent = option.label;
  label.append(box, text);
  return label;
}

export function bindDropdownBehavior(groups: readonly HTMLDetailsElement[]): void {
  const [first] = groups;
  if (!first) return;
  const closeWhenOutside = (event: Event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    // Let pointer clicks land before closing a menu that can change the page's scroll position.
    if (event.type === "focusin" && !target.matches(":focus-visible")) return;
    for (const group of groups) {
      if (group.open && !group.contains(target)) group.open = false;
    }
  };
  first.ownerDocument.addEventListener("click", closeWhenOutside);
  first.ownerDocument.addEventListener("focusin", closeWhenOutside);
  for (const group of groups) {
    group.addEventListener("toggle", () => {
      if (!group.open) return;
      for (const other of groups) if (other !== group) other.open = false;
    });
    group.addEventListener("keydown", event => {
      if (event.key !== "Escape" || !group.open) return;
      group.open = false;
      group.querySelector("summary")?.focus();
    });
  }
}

export function createFilterGroup(root: HTMLDetailsElement, allLabel: string): FilterGroup {
  const optionsBox = requiredPart(root, ".filter-options", HTMLElement);
  const valueText = requiredPart(root, ".filter-value", HTMLElement);
  let labels = new Map<string, string>();
  const boxes = () => [...optionsBox.querySelectorAll("input")];

  return {
    showOptions: options => {
      labels = new Map(options.map(option => [option.value, option.label]));
      optionsBox.replaceChildren(...options.map(optionRow));
    },
    showSelection: selected => {
      for (const box of boxes()) box.checked = selected.includes(box.value);
      const [only] = selected;
      if (only === undefined) valueText.textContent = allLabel;
      else
        valueText.textContent =
          selected.length === 1 ? (labels.get(only) ?? only) : `${String(selected.length)} selected`;
    },
    onSelectionChange: handler => {
      optionsBox.addEventListener("change", () => {
        handler(boxes().flatMap(box => (box.checked ? [box.value] : [])));
      });
    }
  };
}
