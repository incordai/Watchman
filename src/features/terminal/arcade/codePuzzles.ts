// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/**
 * Fill-the-gap code puzzles for the empty-session game strip.
 *
 * Each puzzle is a short, real snippet with one piece missing (`GAP` marks
 * it, on exactly one line), the piece that completes it, a few pieces that
 * do not, and two lines on what the piece is and when you would reach for
 * it. Decoys are chosen so that only the answer gives working code that does
 * what the snippet's names say.
 *
 * Read by ui/CodePuzzle.tsx; checked by codePuzzles.test.ts.
 */

export const GAP = "___";

export type CodeLanguage =
  | "Python"
  | "TypeScript"
  | "JavaScript"
  | "Rust"
  | "Go"
  | "SQL"
  | "Bash";

export type CodePuzzle = {
  id: string;
  language: CodeLanguage;
  /** What the snippet is doing, shown above the code. */
  title: string;
  lines: readonly string[];
  answer: string;
  decoys: readonly string[];
  /** What the missing piece is. */
  what: string;
  /** When you would use it. */
  when: string;
};

export const CODE_PUZZLES: readonly CodePuzzle[] = [
  {
    id: "py-enumerate",
    language: "Python",
    title: "Loop over a list with each item's position",
    lines: [
      'names = ["ada", "linus", "grace"]',
      `for i, name in ${GAP}(names):`,
      "    print(i, name)",
    ],
    answer: "enumerate",
    decoys: ["range", "len", "sorted"],
    what: "enumerate() pairs every item with its position, counting from 0.",
    when: "When a loop needs both the index and the item, instead of indexing with range(len(...)).",
  },
  {
    id: "py-with",
    language: "Python",
    title: "Read a file and always close it",
    lines: [`${GAP} open("notes.txt") as f:`, "    text = f.read()"],
    answer: "with",
    decoys: ["for", "try", "def"],
    what: "with runs a context manager: the file is opened for the block and closed when the block ends, even if an error is raised.",
    when: "Whenever you hold something that must be released: files, locks, network connections.",
  },
  {
    id: "py-comprehension",
    language: "Python",
    title: "Build a new list from an old one",
    lines: ["nums = [1, 2, 3, 4]", `squares = [n * n ${GAP} n in nums]`],
    answer: "for",
    decoys: ["if", "while", "with"],
    what: "A list comprehension builds a new list from an iterable in a single expression.",
    when: "To map or filter a list in one readable line instead of a loop that calls append.",
  },
  {
    id: "py-dict-get",
    language: "Python",
    title: "Look up a key that might be missing",
    lines: ['ages = {"ada": 36}', `age = ages.${GAP}("linus", 0)`],
    answer: "get",
    decoys: ["keys", "items", "values"],
    what: "dict.get returns the value for a key, or the default you give it when the key is missing, without raising KeyError.",
    when: "When a missing key is normal and a fallback value is fine.",
  },
  {
    id: "py-fstring",
    language: "Python",
    title: "Put a variable inside a string",
    lines: ['name = "ada"', `print(${GAP}"hello, {name}")`],
    answer: "f",
    decoys: ["r", "b", "u"],
    what: "An f-string evaluates the expressions in braces and inserts their values into the text.",
    when: "Building messages from variables; clearer than joining with + or calling .format().",
  },
  {
    id: "ts-interface",
    language: "TypeScript",
    title: "Describe the shape of an object",
    lines: [`${GAP} User {`, "  id: number;", "  name: string;", "}"],
    answer: "interface",
    decoys: ["enum", "const", "import"],
    what: "An interface names the properties an object has and the type of each.",
    when: "Typing data passed between functions: API responses, props, function options.",
  },
  {
    id: "ts-await",
    language: "TypeScript",
    title: "Wait for a network request",
    lines: [
      "async function load(url: string) {",
      `  const res = ${GAP} fetch(url);`,
      "  return res.json();",
      "}",
    ],
    answer: "await",
    decoys: ["yield", "async", "new"],
    what: "await pauses an async function until a Promise settles, then gives you its value.",
    when: "Calling anything that returns a Promise: network requests, file reads, timers.",
  },
  {
    id: "ts-union",
    language: "TypeScript",
    title: "Allow only a fixed set of values",
    lines: [`type Status = "idle" ${GAP} "running" | "done";`],
    answer: "|",
    decoys: ["||", ",", "+"],
    what: "A union type says a value is one of several types; here, one of three exact strings.",
    when: "Modelling a fixed set of states or options that the compiler can check for you.",
  },
  {
    id: "ts-optional-chaining",
    language: "TypeScript",
    title: "Read a nested field that may be missing",
    lines: [`const city = user.address${GAP}.city;`],
    answer: "?",
    decoys: ["#", "@", "::"],
    what: "Optional chaining (?.) returns undefined if the value before it is null or undefined, instead of throwing.",
    when: "Reading nested data where a level can be absent, like optional fields in an API response.",
  },
  {
    id: "ts-generic",
    language: "TypeScript",
    title: "One function for any element type",
    lines: [
      `function first<T>(items: T[]): ${GAP} | undefined {`,
      "  return items[0];",
      "}",
    ],
    answer: "T",
    decoys: ["T[]", "void", "never"],
    what: "A type parameter (T) lets one function work for any element type while keeping that type exact.",
    when: "Writing reusable helpers such as first, map or a typed cache.",
  },
  {
    id: "js-let",
    language: "JavaScript",
    title: "A variable that changes",
    lines: [
      `${GAP} total = 0;`,
      "for (const n of [1, 2, 3]) {",
      "  total += n;",
      "}",
    ],
    answer: "let",
    decoys: ["const", "static", "new"],
    what: "let declares a variable you can reassign, visible only inside its block.",
    when: "Counters and running totals; use const for values that never change.",
  },
  {
    id: "js-map",
    language: "JavaScript",
    title: "Change every item in an array",
    lines: [
      "const prices = [10, 20, 30];",
      `const withTax = prices.${GAP}((p) => p * 1.2);`,
    ],
    answer: "map",
    decoys: ["filter", "forEach", "find"],
    what: "map calls a function on every item and returns a new array of the results.",
    when: "Transforming each element of an array without changing the original.",
  },
  {
    id: "js-destructuring",
    language: "JavaScript",
    title: "Pull fields out of an object",
    lines: [
      'const user = { name: "ada", role: "admin" };',
      `const { name, ${GAP} } = user;`,
    ],
    answer: "role",
    decoys: ["user", "admin", "0"],
    what: "Object destructuring copies properties into variables with the same names.",
    when: "Taking several fields out of an object at once: function options, props, API data.",
  },
  {
    id: "js-spread",
    language: "JavaScript",
    title: "Copy an object and change one field",
    lines: [
      'const base = { theme: "dark" };',
      `const settings = { ${GAP}base, fontSize: 14 };`,
    ],
    answer: "...",
    decoys: ["*", "&", "@"],
    what: "The spread operator copies every property of an object (or item of an array) into a new one.",
    when: "Making an updated copy without mutating the original, as React state updates do.",
  },
  {
    id: "rs-match",
    language: "Rust",
    title: "Pick a value by pattern",
    lines: [
      "let n = 3;",
      `let word = ${GAP} n {`,
      '    1 => "one",',
      '    2 => "two",',
      '    _ => "many",',
      "};",
    ],
    answer: "match",
    decoys: ["if", "switch", "loop"],
    what: "match compares a value against patterns and runs the first arm that fits; together the arms must cover every case.",
    when: "Branching on enums, Option, Result or numbers, instead of a long if-else chain.",
  },
  {
    id: "rs-question-mark",
    language: "Rust",
    title: "Pass an error up to the caller",
    lines: [
      "fn read(path: &str) -> std::io::Result<String> {",
      `    let text = std::fs::read_to_string(path)${GAP};`,
      "    Ok(text)",
      "}",
    ],
    answer: "?",
    decoys: ["!", ";", "&"],
    what: "The ? operator unwraps an Ok value, or returns the error from the function straight away.",
    when: "Inside functions that return Result or Option, to pass failures up without a match on every call.",
  },
  {
    id: "rs-borrow",
    language: "Rust",
    title: "Read a value without taking it",
    lines: [`fn len(s: ${GAP}String) -> usize {`, "    s.len()", "}"],
    answer: "&",
    decoys: ["*", "~", "%"],
    what: "&String is a borrow: the function reads the string without taking ownership, so the caller keeps it.",
    when: "Passing data a function only needs to read; take ownership only when it must keep or consume the value.",
  },
  {
    id: "rs-mut",
    language: "Rust",
    title: "A value you will change",
    lines: [`let ${GAP} v = Vec::new();`, "v.push(1);"],
    answer: "mut",
    decoys: ["ref", "const", "static"],
    what: "Variables in Rust are immutable by default; mut allows this one to change.",
    when: "Whenever you modify a value after creating it: pushing to a Vec, counters, buffers.",
  },
  {
    id: "go-err",
    language: "Go",
    title: "Stop when something fails",
    lines: [
      'f, err := os.Open("notes.txt")',
      `if err ${GAP} nil {`,
      "    return err",
      "}",
    ],
    answer: "!=",
    decoys: ["==", "!", "<>"],
    what: "Go returns errors as ordinary values; checking err != nil right after the call catches a failure.",
    when: "After every call that can fail, before using its other results.",
  },
  {
    id: "go-short-decl",
    language: "Go",
    title: "Declare a new variable",
    lines: [`count ${GAP} 0`, "count++"],
    answer: ":=",
    decoys: ["==", "=>", "<-"],
    what: ":= declares a new variable and infers its type from the value.",
    when: "New local variables inside functions; use = to assign to one that already exists.",
  },
  {
    id: "go-defer",
    language: "Go",
    title: "Clean up when the function ends",
    lines: [
      "f, err := os.Open(path)",
      "if err != nil {",
      "    return err",
      "}",
      `${GAP} f.Close()`,
    ],
    answer: "defer",
    decoys: ["go", "return", "break"],
    what: "defer schedules a call to run when the surrounding function returns.",
    when: "Cleanup that must always happen: closing files, unlocking mutexes, ending spans.",
  },
  {
    id: "go-range",
    language: "Go",
    title: "Loop over a collection",
    lines: [`for i, v := ${GAP} items {`, "    fmt.Println(i, v)", "}"],
    answer: "range",
    decoys: ["in", "of", "each"],
    what: "range walks a slice, map, string or channel, giving the index (or key) and the value.",
    when: "Looping over collections.",
  },
  {
    id: "sql-where",
    language: "SQL",
    title: "Only the rows you want",
    lines: ["SELECT name, email", "FROM users", `${GAP} active = true;`],
    answer: "WHERE",
    decoys: ["ORDER", "GROUP", "LIMIT"],
    what: "WHERE keeps only the rows that match a condition.",
    when: "Filtering rows before they are returned, updated or deleted.",
  },
  {
    id: "sql-join",
    language: "SQL",
    title: "Combine two tables",
    lines: [
      "SELECT o.id, u.name",
      "FROM orders o",
      `${GAP} users u ON u.id = o.user_id;`,
    ],
    answer: "JOIN",
    decoys: ["UNION", "WITH", "INTO"],
    what: "JOIN combines rows from two tables wherever the ON condition matches.",
    when: "Reading related data kept in separate tables, like orders and the users who placed them.",
  },
  {
    id: "sql-group-by",
    language: "SQL",
    title: "Count per category",
    lines: ["SELECT country, COUNT(*)", "FROM users", `${GAP} BY country;`],
    answer: "GROUP",
    decoys: ["ORDER", "SORT", "SPLIT"],
    what: "GROUP BY collapses rows with the same value into one, so COUNT, SUM and the like run per group.",
    when: "Totals per category: users per country, sales per month.",
  },
  {
    id: "sh-pipe",
    language: "Bash",
    title: "Feed one command into the next",
    lines: [`cat access.log ${GAP} grep "404" | wc -l`],
    answer: "|",
    decoys: [">", "&&", ";"],
    what: "A pipe sends one command's output into the next command's input.",
    when: "Chaining small tools together: filter, then count, then sort.",
  },
  {
    id: "sh-variable",
    language: "Bash",
    title: "Use a variable's value",
    lines: ['name="ada"', `echo "hello, ${GAP}name"`],
    answer: "$",
    decoys: ["@", "%", "&"],
    what: "$name expands to the variable's value; the double quotes keep any spaces intact.",
    when: "Using variables inside commands and strings.",
  },
  {
    id: "sh-test",
    language: "Bash",
    title: "Check that a file exists",
    lines: [`if ${GAP} -f config.toml ]; then`, '  echo "found"', "fi"],
    answer: "[",
    decoys: ["(", "{", "<"],
    what: "[ ... ] is the test command; -f is true when a regular file exists at that path.",
    when: "Branching on files, strings or numbers in a script.",
  },
];

export const CODE_LANGUAGES: readonly CodeLanguage[] = [
  ...new Set(CODE_PUZZLES.map((puzzle) => puzzle.language)),
];

export type LanguageFilter = CodeLanguage | "All";

export function puzzlesFor(filter: LanguageFilter): CodePuzzle[] {
  return CODE_PUZZLES.filter(
    (puzzle) => filter === "All" || puzzle.language === filter,
  );
}

/** Fisher-Yates over a copy; `random` is injectable so tests are exact. */
export function shuffled<T>(items: readonly T[], random = Math.random): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

/** The pieces to offer for a puzzle, the answer among the decoys. */
export function piecesFor(puzzle: CodePuzzle, random = Math.random): string[] {
  return shuffled([puzzle.answer, ...puzzle.decoys], random);
}

export function isAnswer(puzzle: CodePuzzle, piece: string): boolean {
  return piece === puzzle.answer;
}

/**
 * What the puzzle's pixel buddy says (ui/CodePuzzle.tsx), in the same short
 * uppercase voice as the arcade games' speech bubbles.
 */
export const PUZZLE_OPENERS = [
  "PICK A PIECE",
  "FILL THE GAP",
  "YOUR MOVE",
  "WHICH ONE FITS?",
  "TAKE YOUR TIME",
] as const;

export const PUZZLE_CHEERS = [
  "NICE!",
  "SHIPPED",
  "TESTS PASS",
  "LGTM",
  "CLEAN BUILD",
  "COMPILES!",
  "NAILED IT",
] as const;

export const PUZZLE_NUDGES = [
  "NOPE",
  "TYPE ERROR",
  "WON'T COMPILE",
  "TRY AGAIN",
  "SO CLOSE",
  "NOT QUITE",
] as const;

export function pickLine(
  lines: readonly string[],
  random = Math.random,
): string {
  return lines[Math.floor(random() * lines.length)] ?? lines[0] ?? "";
}

/** The line holding the gap, split around it; null for lines without one. */
export function splitAtGap(line: string): [string, string] | null {
  const at = line.indexOf(GAP);
  if (at < 0) return null;
  return [line.slice(0, at), line.slice(at + GAP.length)];
}
