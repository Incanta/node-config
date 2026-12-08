import { afterAll, describe, expect, test } from "@jest/globals";
import Config from "../../src/config";
import path from "path";

describe("Config with environment variable references", () => {
  process.env.NODE_CONFIG_TEST_ENV_REF = "from-env";
  process.env.NODE_CONFIG_TEST_ENV_SPECIAL = "a$&b$1c";

  const config = new Config({
    configDir: path.join(__dirname),
  });

  afterAll(() => {
    delete process.env.NODE_CONFIG_TEST_ENV_REF;
    delete process.env.NODE_CONFIG_TEST_ENV_SPECIAL;
  });

  test("resolves a whole-value env reference", () => {
    expect(config.get<string>("whole")).toBe("from-env");
  });

  test("resolves env references mixed with text and config references", () => {
    expect(config.get<string>("mixed")).toBe("prefix-from-env-world");
  });

  test("inserts env values literally", () => {
    expect(config.get<string>("special")).toBe("a$&b$1c");
  });

  test("resolves config references that point at env references", () => {
    expect(config.get<string>("indirect")).toBe("from-env-indirect");
  });

  test("resolves env references in arrays", () => {
    expect(config.get<string[]>("nested.arr")).toEqual(["from-env"]);
  });

  test("resolves to an empty string when the environment variable is not set", () => {
    delete process.env.NODE_CONFIG_TEST_ENV_REF;
    const unsetConfig = new Config({
      configDir: path.join(__dirname),
    });

    expect(unsetConfig.get<string>("whole")).toBe("");
    expect(unsetConfig.get<string>("mixed")).toBe("prefix--world");
    expect(unsetConfig.get<string>("indirect")).toBe("-indirect");
    expect(unsetConfig.get<string[]>("nested.arr")).toEqual([""]);
  });
});
