import { describe, expect, it } from "bun:test";
import { keepRequestBody, MAX_KEPT_BODY_BYTES } from "@core/lib/api-request-body";

const json = "application/json";

describe("keepRequestBody", () => {
  it("keeps a JSON body, with the values of secret fields redacted at any depth", () => {
    const body = {
      url: "https://example.com/hook",
      secret: "whsec_123",
      integration: { clientSecret: "abc", accessToken: "def", password: 42, name: "ERP" },
      headers: [{ Authorization: "Bearer xyz" }],
    };

    expect(JSON.parse(keepRequestBody(JSON.stringify(body), json).body!)).toEqual({
      url: "https://example.com/hook",
      secret: "[redacted]",
      integration: { clientSecret: "[redacted]", accessToken: "[redacted]", password: "[redacted]", name: "ERP" },
      headers: [{ Authorization: "[redacted]" }],
    });
  });

  it("leaves out files and says how large they were", () => {
    const pdf = Buffer.alloc(300 * 1024, 1).toString("base64");
    const text = JSON.stringify({ document: { invoiceNumber: "INV-1", attachments: [{ filename: "a.pdf", embeddedDocument: pdf }] } });

    const { body, size } = keepRequestBody(text, json);

    expect(size).toBe(text.length);
    expect(JSON.parse(body!).document.attachments[0]).toEqual({ filename: "a.pdf", embeddedDocument: "[file of 300 KB left out]" });
  });

  it("keeps malformed JSON as sent, but for the secrets it can still find", () => {
    const text = '{"name": "Webhook", "secret": "whsec_\\"123", "url": ';

    expect(keepRequestBody(text, json).body).toBe('{"name": "Webhook", "secret": "[redacted]", "url": ');
  });

  it("keeps XML and text, and leaves out other bodies", () => {
    expect(keepRequestBody("<Invoice/>", "application/xml; charset=utf-8").body).toBe("<Invoice/>");
    expect(keepRequestBody("a=1", "application/x-www-form-urlencoded")).toEqual({ body: null, size: 3 });
    expect(keepRequestBody("", json)).toEqual({ body: null, size: 0 });
  });

  it("leaves out a body that is still too large without its files, but gives its size", () => {
    const text = JSON.stringify({ lines: Array.from({ length: 5_000 }, (_, index) => ({ name: `Line ${index}`, quantity: "1.00" })) });

    const { body, size } = keepRequestBody(text, json);

    expect(size).toBeGreaterThan(MAX_KEPT_BODY_BYTES);
    expect(body).toBeNull();
  });
});
