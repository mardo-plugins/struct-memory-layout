# Struct Memory Layout

Audit C and Rust declarations in a Markdown note. See where bytes go, which fields cross cache lines, and how much a different order could save.

```sh
mardo plugin install mardo.struct-memory-layout
```

For a local checkout, run `mardo plugin install ./struct-memory-layout` from the repository root. Requires Mardo 1.2.8+.

Put the caret in a `struct` or `layout` fence. Open **View → Command Palette** and search for **Struct Memory Layout**. Preview the declared or reordered map, copy a Markdown audit, export SVG to the clipboard, or copy C or Rust compile-time checks. A single matching fence works from anywhere in the note.

```struct
// abi: LP64
// cache-line: 64
struct Packet {
    uint8_t tag;
    uint64_t timestamp;
    uint16_t buf[5];
};
```

The offsets are 0, 8 and 16. Seven interior bytes and six tail bytes bring the size to 32 B. Putting `timestamp` first, then `buf` and `tag`, takes 24 B and saves 25%.

```layout
#[repr(C)]
struct Header { kind: u8, id: u32 }

#[repr(C, packed(2))]
struct Envelope {
    header: Header,
    next: *const Envelope,
    payload: [u16; 17],
}
```

```struct
union Value { uint64_t word; uint8_t bytes[8]; };
#pragma pack(push, 2)
struct Frame { char tag; union Value value; void *owner; };
#pragma pack(pop)
```

## Reading the audit

- Byte indices start at zero. Cell numbers identify fields. Hatching marks padding and gold lines mark cache-line starts. Each union member gets its own track at offset zero.
- Cache analysis assumes a line-aligned base address. Crossings count each boundary within each field. Nested record padding is part of its containing field's size.
- The last declaration is the target. Add `// target: Header` to inspect another. Block directives override **Settings → Plugins** defaults for the ABI and cache-line size.
- Alignment sorting reaches the rounded payload lower bound for ordinary records. Explicitly over-aligned fields can leave gaps. The optimizer checks tighter bounds, tries filling gaps and uses a subset search when needed. It retains the original if a candidate is larger. For large over-aligned records beyond the search budget, **Best order found** means the global minimum is unproven.
- Reordering changes offsets and can break an ABI or wire format. The plugin never rewrites declarations. Compile the copied checks against the original type on your target.

## Model and limits

| Model | Pointer | C long | 64-bit scalar alignment |
|---|---:|---:|---:|
| LP64, default | 8 | 8 | 8 |
| LLP64 | 8 | 4 | 8 |
| ILP32 | 4 | 4 | 4 |

Sizes are in bytes. The ILP32 model uses four-byte alignment for 64-bit scalars. Embedded ABIs vary.

Use fixed-width integers, ordinary C integer types, `size_t`, floats, doubles, pointers, fixed arrays, nested records, unions, `alignas(N)` and `#pragma pack(N)`. Rust supports fixed-width scalars, `usize`, raw pointers, fixed arrays, `repr(C)`, `packed` and `align(N)`. For predictable Rust field order, include `C` in `repr`. The model always preserves declaration order for the original, even when Rust permits reordering.

Use literal sizes and complete by-value types. A leading zero in a C array length selects octal. Rust reads the same digits as decimal. A C flexible array such as `uint16_t tail[]` must follow another field and stay last. It contributes alignment and an offset, and the reported size excludes its variable-length data. Refer to such a record through a pointer when nesting it.

The model rejects empty C records and the nonstandard C `[0]` extension. Rust zero-length arrays and empty `#[repr(C)]` structs retain their alignment and occupy no bytes. A dash in the cache-line column means the field occupies no lines.

Macros, bit-fields, platform-specific vector types and general C++ syntax are outside the grammar. Fences accept up to 32,768 UTF-16 units and 512 fields. Maps show up to 512 byte cells with a truncation notice. Markdown retains all offsets.

## Verification

Run `npm test` and `npm run test:jsc` in this directory. No install step is needed. Node checks 100 C structs and unions against Clang, including 20 hand-calculated layouts. Both runtimes run 720 seeded cases, 90 exhaustive order checks and 500 complex layout renders. Each generated SVG passes through `xmllint --noout --nonet`.

The plugin runs offline. Its only permission is `clipboard`, used by explicit copy commands. No default shortcuts. MIT © 2026 Floof Logic LLC.
