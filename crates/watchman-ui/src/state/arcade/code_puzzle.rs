//! Multi-language fill-the-gap Code Puzzle engine (slide 5 of the empty-session arcade strip).

#![forbid(unsafe_code)]

#[derive(Clone, Copy, Debug)]
pub struct CodePuzzleItem {
    pub id: &'static str,
    pub language: &'static str,
    pub title: &'static str,
    pub lines: &'static [&'static str],
    pub answer: &'static str,
    pub decoys: &'static [&'static str],
    pub what: &'static str,
    pub when: &'static str,
}

pub const CODE_LANGUAGES: &[&str] = &[
    "All",
    "Python",
    "TypeScript",
    "JavaScript",
    "Rust",
    "Go",
    "SQL",
    "Bash",
];

pub const CODE_PUZZLES: &[CodePuzzleItem] = &[
    CodePuzzleItem {
        id: "py-enumerate",
        language: "Python",
        title: "Loop over a list with each item's position",
        lines: &[
            "names = [\"ada\", \"linus\", \"grace\"]",
            "for i, name in ___(names):",
            "    print(i, name)",
        ],
        answer: "enumerate",
        decoys: &["range", "len", "sorted"],
        what: "enumerate() pairs every item with its position, counting from 0.",
        when: "When a loop needs both the index and the item instead of range(len(...)).",
    },
    CodePuzzleItem {
        id: "py-with",
        language: "Python",
        title: "Read a file and always close it",
        lines: &["___ open(\"notes.txt\") as f:", "    text = f.read()"],
        answer: "with",
        decoys: &["for", "try", "def"],
        what: "with runs a context manager so the file closes cleanly even on error.",
        when: "Whenever holding files, locks, or network sockets.",
    },
    CodePuzzleItem {
        id: "py-dict-get",
        language: "Python",
        title: "Look up a key that might be missing",
        lines: &["ages = {\"ada\": 36}", "age = ages.___(\"linus\", 0)"],
        answer: "get",
        decoys: &["keys", "items", "values"],
        what: "dict.get returns the value or a fallback default without raising KeyError.",
        when: "When a missing key is normal and a fallback value is fine.",
    },
    CodePuzzleItem {
        id: "ts-await",
        language: "TypeScript",
        title: "Wait for a network request",
        lines: &[
            "async function load(url: string) {",
            "  const res = ___ fetch(url);",
            "  return res.json();",
            "}",
        ],
        answer: "await",
        decoys: &["yield", "async", "new"],
        what: "await pauses an async function until a Promise settles and returns its value.",
        when: "Calling network requests, file reads, or timers returning Promises.",
    },
    CodePuzzleItem {
        id: "ts-union",
        language: "TypeScript",
        title: "Allow only a fixed set of values",
        lines: &["type Status = \"idle\" ___ \"running\" | \"done\";"],
        answer: "|",
        decoys: &["||", ",", "+"],
        what: "A union type restricts a value to one of several exact variants.",
        when: "Modeling finite state machines checked by the compiler.",
    },
    CodePuzzleItem {
        id: "ts-opt",
        language: "TypeScript",
        title: "Read a nested field that may be missing",
        lines: &["const city = user.address___.city;"],
        answer: "?",
        decoys: &["#", "@", "::"],
        what: "Optional chaining (?.) yields undefined instead of throwing on nullish parents.",
        when: "Reading nested optional fields in API payloads.",
    },
    CodePuzzleItem {
        id: "js-map",
        language: "JavaScript",
        title: "Transform every item in an array",
        lines: &[
            "const prices = [10, 20, 30];",
            "const withTax = prices.___((p) => p * 1.2);",
        ],
        answer: "map",
        decoys: &["filter", "forEach", "find"],
        what: "map transforms every item and returns a new array of equal length.",
        when: "Deriving a transformed list without mutating the original.",
    },
    CodePuzzleItem {
        id: "js-spread",
        language: "JavaScript",
        title: "Copy an object and change one field",
        lines: &[
            "const base = { theme: \"dark\" };",
            "const settings = { ___base, fontSize: 14 };",
        ],
        answer: "...",
        decoys: &["*", "&", "@"],
        what: "The spread operator copies all enumerable properties into a new object.",
        when: "Creating immutable state updates.",
    },
    CodePuzzleItem {
        id: "rs-match",
        language: "Rust",
        title: "Pick a value by exhaustive pattern",
        lines: &[
            "let word = ___ n {",
            "    1 => \"one\",",
            "    _ => \"many\",",
            "};",
        ],
        answer: "match",
        decoys: &["if", "switch", "loop"],
        what: "match tests a value against exhaustive patterns checked at compile time.",
        when: "Branching cleanly over enums, Option, Result, or integers.",
    },
    CodePuzzleItem {
        id: "rs-qmark",
        language: "Rust",
        title: "Propagate an error up to the caller",
        lines: &[
            "fn read(p: &str) -> std::io::Result<String> {",
            "    let s = std::fs::read_to_string(p)___;",
            "    Ok(s)",
            "}",
        ],
        answer: "?",
        decoys: &["!", ";", "&"],
        what: "The ? operator unwraps Ok or returns Err early from the function.",
        when: "Composing fallible operations cleanly without nested match blocks.",
    },
    CodePuzzleItem {
        id: "rs-borrow",
        language: "Rust",
        title: "Read a String without taking ownership",
        lines: &["fn len(s: ___String) -> usize {", "    s.len()", "}"],
        answer: "&",
        decoys: &["*", "~", "%"],
        what: "&String borrows immutably so the caller keeps ownership.",
        when: "Passing data to read-only helpers without cloning.",
    },
    CodePuzzleItem {
        id: "go-defer",
        language: "Go",
        title: "Close a resource when the function exits",
        lines: &["f, _ := os.Open(\"data.txt\")", "___ f.Close()"],
        answer: "defer",
        decoys: &["go", "return", "finally"],
        what: "defer schedules a call to run right before the surrounding function returns.",
        when: "Unlocking mutexes or closing files right next to where they open.",
    },
    CodePuzzleItem {
        id: "sql-group",
        language: "SQL",
        title: "Count orders per customer",
        lines: &[
            "SELECT customer_id, COUNT(*)",
            "FROM orders",
            "___ BY customer_id;",
        ],
        answer: "GROUP",
        decoys: &["ORDER", "SORT", "JOIN"],
        what: "GROUP BY collapses rows sharing a key so aggregates like COUNT(*) run per group.",
        when: "Summarizing metrics per user, day, or category.",
    },
    CodePuzzleItem {
        id: "sh-pipe",
        language: "Bash",
        title: "Send one command's output into another",
        lines: &["cat server.log ___ grep ERROR"],
        answer: "|",
        decoys: &[">", "&&", ";"],
        what: "A pipe (|) streams stdout of the left command into stdin of the right.",
        when: "Chaining small CLI filters together without temp files.",
    },
];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PuzzleStatus {
    Open,
    Wrong,
    Solved,
}

pub struct CodePuzzleState {
    pub filter: &'static str,
    pub puzzle_idx: usize,
    pub status: PuzzleStatus,
    pub wrong_piece: Option<String>,
    pub solved_count: u32,
    pub buddy_line: String,
    pub talk_pose: Option<&'static str>,
    pub talk_rem_ms: f32,
}

impl Default for CodePuzzleState {
    fn default() -> Self {
        Self {
            filter: "All",
            puzzle_idx: 0,
            status: PuzzleStatus::Open,
            wrong_piece: None,
            solved_count: 0,
            buddy_line: "PICK THE PIECE THAT FITS".into(),
            talk_pose: Some("wave"),
            talk_rem_ms: 1400.0,
        }
    }
}

impl CodePuzzleState {
    pub fn filtered_indices(&self) -> Vec<usize> {
        CODE_PUZZLES
            .iter()
            .enumerate()
            .filter(|(_, p)| self.filter == "All" || p.language == self.filter)
            .map(|(i, _)| i)
            .collect()
    }

    pub fn current(&self) -> &'static CodePuzzleItem {
        let list = self.filtered_indices();
        let idx = if list.is_empty() {
            0
        } else {
            list[self.puzzle_idx % list.len()]
        };
        &CODE_PUZZLES[idx]
    }

    pub fn choices(&self) -> Vec<&'static str> {
        let p = self.current();
        let mut items: Vec<&'static str> = Vec::with_capacity(1 + p.decoys.len());
        items.push(p.answer);
        items.extend_from_slice(p.decoys);
        let rot = p
            .id
            .bytes()
            .fold(0usize, |acc, b| acc.wrapping_add(b as usize))
            % items.len();
        items.rotate_left(rot);
        items
    }

    pub fn pick_piece(&mut self, piece: &str) {
        if self.status == PuzzleStatus::Solved {
            return;
        }
        let p = self.current();
        if piece == p.answer {
            self.status = PuzzleStatus::Solved;
            self.wrong_piece = None;
            self.solved_count += 1;
            self.buddy_line = "CLEAN FIT · +1".into();
            self.talk_pose = Some("wave");
            self.talk_rem_ms = 1400.0;
        } else {
            self.status = PuzzleStatus::Wrong;
            self.wrong_piece = Some(piece.to_string());
            self.buddy_line = "NOT QUITE — TRY ANOTHER".into();
            self.talk_pose = Some("review");
            self.talk_rem_ms = 1200.0;
        }
    }

    pub fn next_puzzle(&mut self) {
        self.puzzle_idx = self.puzzle_idx.wrapping_add(1);
        self.status = PuzzleStatus::Open;
        self.wrong_piece = None;
        self.buddy_line = "FILL THE GAP".into();
        self.talk_pose = Some("wave");
        self.talk_rem_ms = 1000.0;
    }

    pub fn set_filter(&mut self, lang: &'static str) {
        self.filter = lang;
        self.puzzle_idx = 0;
        self.status = PuzzleStatus::Open;
        self.wrong_piece = None;
    }

    pub fn tick(&mut self, dt_ms: f32) {
        if self.talk_rem_ms > 0.0 {
            self.talk_rem_ms = (self.talk_rem_ms - dt_ms).max(0.0);
            if self.talk_rem_ms <= 0.0 {
                self.talk_pose = None;
            }
        }
    }
}
