import { describe, expect, test } from "bun:test";
import { shortenId } from "../lib/shorten-id";

describe("shortenId", () => {
  test("keeps the first 6 and last 6 characters separated by an ellipsis", () => {
    expect(shortenId("doc_01J8Q1234567890ABCDEFGX3D2")).toBe("doc_01...FGX3D2");
    expect(shortenId("c_01J8Q1234567890ABCDEFGX3D2")).toBe("c_01J8...FGX3D2");
    expect(shortenId("lbl_01J8Q1234567890ABCDEFGX3D2")).toBe("lbl_01...FGX3D2");
    expect(shortenId("rul_01J8Q1234567890ABCDEFGX3D2")).toBe("rul_01...FGX3D2");
    expect(shortenId("key_01J8Q1234567890ABCDEFGX3D2")).toBe("key_01...FGX3D2");
  });

  test("leaves IDs untouched when shortening would not make them shorter", () => {
    expect(shortenId("doc_12345")).toBe("doc_12345");
    expect(shortenId("doc_12345678901")).toBe("doc_12345678901");
  });

  test("shortens IDs longer than 15 characters", () => {
    expect(shortenId("doc_123456789012")).toBe("doc_12...789012");
  });
});
