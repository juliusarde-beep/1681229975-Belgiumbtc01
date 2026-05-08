import { describe, expect, test } from "bun:test"
import { parseBitbucketUrl } from "./bitbucket-api"

describe("parseBitbucketUrl", () => {
  test("browse URL with /browse suffix", () => {
    expect(parseBitbucketUrl("https://git.moscow.alfaintra.net/projects/LKADIR/repos/lkadir/browse")).toEqual({
      baseUrl: "https://git.moscow.alfaintra.net",
      project: "LKADIR",
      slug: "lkadir",
      branch: undefined,
    })
  })

  test("browse URL without /browse suffix", () => {
    expect(parseBitbucketUrl("https://git.moscow.alfaintra.net/projects/LKADIR/repos/lkadir")).toEqual({
      baseUrl: "https://git.moscow.alfaintra.net",
      project: "LKADIR",
      slug: "lkadir",
      branch: undefined,
    })
  })

  test("browse URL with ?at=refs%2Fheads%2F<branch>", () => {
    expect(
      parseBitbucketUrl(
        "https://git.moscow.alfaintra.net/projects/LKADIR/repos/lkadir/browse?at=refs%2Fheads%2Fmaster",
      ),
    ).toEqual({
      baseUrl: "https://git.moscow.alfaintra.net",
      project: "LKADIR",
      slug: "lkadir",
      branch: "master",
    })
  })

  test("scm git clone URL", () => {
    expect(parseBitbucketUrl("https://git.moscow.alfaintra.net/scm/LKADIR/lkadir.git")).toEqual({
      baseUrl: "https://git.moscow.alfaintra.net",
      project: "LKADIR",
      slug: "lkadir",
    })
  })

  test("scm without .git suffix", () => {
    expect(parseBitbucketUrl("https://git.moscow.alfaintra.net/scm/LKADIR/lkadir")).toEqual({
      baseUrl: "https://git.moscow.alfaintra.net",
      project: "LKADIR",
      slug: "lkadir",
    })
  })

  test("trims whitespace", () => {
    expect(parseBitbucketUrl("  https://host/projects/X/repos/Y/browse  ")).toMatchObject({
      project: "X",
      slug: "Y",
    })
  })

  test("rejects garbage input", () => {
    expect(parseBitbucketUrl("")).toBeNull()
    expect(parseBitbucketUrl("not a url")).toBeNull()
    expect(parseBitbucketUrl("https://host/random/path")).toBeNull()
    expect(parseBitbucketUrl("ssh://git@host/X/Y.git")).toBeNull()
  })

  test("rejects http(s) but unknown structure", () => {
    expect(parseBitbucketUrl("https://host/projects")).toBeNull()
    expect(parseBitbucketUrl("https://host/projects/X")).toBeNull()
  })
})
