import { findParent, isInside, joinName, splitName } from "./project-nesting";

describe("isInside", () => {
  it.each([
    ["Apps/a", "Apps"],
    ["Apps/a/b", "Apps"],
    ["Apps/a/b", "Apps/a"],
    ["/Apps/a/", "Apps"],
    ["Apps/a", "//Apps//"],
    ["Apps//a", "Apps"],
  ])("%s is inside %s", (name, parent) => {
    expect(isInside(name, parent)).toBe(true);
  });

  it.each([
    ["Apps", "Apps"],
    ["Apps/", "Apps"],
    ["Apps2", "Apps"],
    ["Apps2/a", "Apps"],
    ["Apps/a", "apps"],
    ["Apps", "Apps/a"],
    ["x/Apps/a", "Apps"],
    ["Apps / a", "Apps"],
    ["", "Apps"],
    ["Apps/a", ""],
    ["/a", ""],
    ["Apps/a", "/"],
    [null, "Apps"],
    ["Apps/a", null],
  ])("%j is not inside %j", (name, parent) => {
    expect(isInside(name, parent)).toBe(false);
  });
});

describe("findParent", () => {
  const projects = ["Apps/a", null, "Apps", "Apps2", "Apps/a/b/c"].map((originalName) => ({
    originalName,
  }));

  it("takes the longest name", () => {
    expect(findParent("Apps/a/b", projects)?.originalName).toBe("Apps/a");
    expect(findParent("Apps/x/y", projects)?.originalName).toBe("Apps");
  });

  it("does not count the slashes at the ends", () => {
    const slashes = [{ originalName: "//Apps//" }, { originalName: "Apps/a" }];
    expect(findParent("Apps/a/b", slashes)?.originalName).toBe("Apps/a");
  });

  it.each([
    ["Apps/a", "Apps/a"],
    ["Apps/a", "/Apps/a/"],
  ])("takes none of two called %j and %j, nor one further out", (first, second) => {
    const twice = ["Apps", first, second, null].map((originalName) => ({ originalName }));

    expect(findParent("Apps/a/b", twice)).toBeUndefined();
    expect(findParent("Apps/x", twice)?.originalName).toBe("Apps");
  });

  it("does not mind two with the same name further out", () => {
    const twice = ["Apps", "Apps", "Apps/a", null, null].map((originalName) => ({ originalName }));

    expect(findParent("Apps/a/b", twice)?.originalName).toBe("Apps/a");
  });

  it("finds none", () => {
    expect(findParent("Apps", projects)).toBeUndefined();
    expect(findParent("other/a", projects)).toBeUndefined();
    expect(findParent(null, projects)).toBeUndefined();
  });
});

describe("joinName and splitName", () => {
  const projects = ["Apps", "//web//", "Twice", "Twice"].map((originalName) => ({ originalName }));

  it("puts the name of the parent in front", () => {
    expect(joinName(null, "a/b")).toBe("a/b");
    expect(joinName("//Apps//", "shop")).toBe("Apps/shop");
  });

  it.each([
    ["Apps/shop", "Apps", "shop"],
    ["Apps/a/b/", "Apps", "a/b"],
    ["web/shop", "//web//", "shop"],
  ])("splits %j", (name, parent, rest) => {
    const parts = splitName(name, projects);

    expect([parts.parent?.originalName, parts.rest]).toEqual([parent, rest]);
  });

  it.each(["other/shop", "Twice/shop", "Apps", "/Apps/"])("keeps all of %j", (name) => {
    expect(splitName(name, projects)).toEqual({ parent: undefined, rest: name });
  });
});

describe("splitName with a rest which could not be typed", () => {
  const projects = [{ originalName: "Apps" }];

  it.each(["Apps/   ", "Apps/ /"])("keeps %j whole", (name) => {
    expect(splitName(name, projects)).toEqual({ parent: undefined, rest: name });
  });
});
