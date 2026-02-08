import { describe, it, expect } from "vitest";
import { shouldCapture, detectCategory } from "../src/memory.js";

describe("shouldCapture", () => {
  it("rejects short text", () => {
    expect(shouldCapture("hi")).toBe(false);
  });

  it("rejects very long text", () => {
    expect(shouldCapture("x".repeat(501))).toBe(false);
  });

  it("rejects text with relevant-memories tag", () => {
    expect(shouldCapture("Hello <relevant-memories>stuff</relevant-memories>")).toBe(false);
  });

  it("rejects XML-like system content", () => {
    expect(shouldCapture("<system>some content</system>")).toBe(false);
  });

  it("rejects markdown-heavy agent responses", () => {
    expect(shouldCapture("**Title**\n- item 1\n- item 2")).toBe(false);
  });

  it("captures text with 'remember'", () => {
    expect(shouldCapture("Please remember my email is test@example.com")).toBe(true);
  });

  it("captures text with preferences", () => {
    expect(shouldCapture("I prefer dark mode in all my applications")).toBe(true);
  });

  it("captures text with phone number", () => {
    expect(shouldCapture("My number is +1234567890123")).toBe(true);
  });

  it("captures text with email", () => {
    expect(shouldCapture("Contact me at user@example.com please")).toBe(true);
  });

  it("captures 'my X is' patterns", () => {
    expect(shouldCapture("My name is John and I work at Acme")).toBe(true);
  });

  it("captures 'always/never/important' patterns", () => {
    expect(shouldCapture("It's important to always validate input")).toBe(true);
  });

  it("captures 'decided' patterns", () => {
    expect(shouldCapture("We decided to use PostgreSQL for the database")).toBe(true);
  });

  it("rejects text without trigger patterns", () => {
    expect(shouldCapture("The weather is nice today in the park")).toBe(false);
  });
});

describe("detectCategory", () => {
  it("detects preference", () => {
    expect(detectCategory("I prefer TypeScript over JavaScript")).toBe("preference");
  });

  it("detects decision", () => {
    expect(detectCategory("We decided to use React")).toBe("decision");
  });

  it("detects entity from phone number", () => {
    expect(detectCategory("Call me at +1234567890123")).toBe("entity");
  });

  it("detects entity from email", () => {
    expect(detectCategory("My email is test@example.com")).toBe("entity");
  });

  it("detects fact", () => {
    expect(detectCategory("The server is running on port 8080")).toBe("fact");
  });

  it("returns 'other' for unclassified text", () => {
    // This text intentionally avoids all trigger words
    expect(detectCategory("xyz abc 123")).toBe("other");
  });
});
