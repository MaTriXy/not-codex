import * as Schema from "effect/Schema";
import * as SchemaGetter from "effect/SchemaGetter";
export type Row = Record<string, unknown>;
export const isRow = (value: unknown): value is Row =>
  typeof value === "object" && value !== null && !Array.isArray(value);

// A dictionary is local to one response. Short and unique strings stay inline.
export function snapshotStrings(encode: boolean, table: unknown) {
  const counts = new Map<string, number>();
  const positions = new Map<string, number>();
  const ids: string[] = [];
  const count = (row: Row, key: string) => {
    const value = row[key];
    if (typeof value === "string" && value.length >= 8)
      counts.set(value, (counts.get(value) ?? 0) + 1);
  };
  const ref = (row: Row, key: string) => {
    const value = row[key];
    if (encode) {
      if (typeof value !== "string" || (counts.get(value) ?? 0) < 2) return;
      let index = positions.get(value);
      if (index === undefined) {
        index = ids.length;
        positions.set(value, index);
        ids.push(value);
      }
      row[key] = index;
    } else if (
      typeof value === "number" &&
      Number.isSafeInteger(value) &&
      value >= 0 &&
      Array.isArray(table) &&
      typeof table[value] === "string"
    ) {
      row[key] = table[value];
    }
  };
  return { count, ref, ids };
}

// Decode through the original schema after expanding references. Invalid
// dictionary positions stay numeric and fail the field's string schema.
export function withSnapshotWire<T, E>(
  schema: Schema.Codec<T, E>,
  transform: (input: unknown, encode: boolean) => unknown,
) {
  const codec = Schema.toCodecJson(schema);
  // The inner codec validates the expanded values. Avoid a second traversal
  // of the entire parsed JSON document by the outer transport codec.
  return Schema.Any.pipe(
    Schema.decodeTo(codec, {
      decode: SchemaGetter.transform(
        (value: unknown) => transform(value, false) as typeof codec.Encoded,
      ),
      encode: SchemaGetter.transform((value: typeof codec.Encoded) => transform(value, true)),
    }),
  );
}
