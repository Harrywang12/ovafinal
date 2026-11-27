import { describe, expect, it } from "vitest";
import { buildRuleIndexChunks, topicTagsForRule } from "../lib/rule-indexing";

describe("rule-aware source indexing", () => {
  it("keeps Canadian rules and cross-page modifications, excluding every page of the FIVB appendix", () => {
    const chunks = buildRuleIndexChunks([
      { pageNumber: 18, text: "4.3 EQUIPMENT\n4.3.3 Players' jerseys must be numbered from 1 to 99." },
      { pageNumber: 19, text: "Volleyball Canada: Preserve this domestic continuation across the page boundary." },
      { pageNumber: 40, text: "19.1 DESIGNATION OF THE LIBERO\n18U teams may use up to two Liberos per set, with one on court at a time." },
      { pageNumber: 88, text: "SECTION IV\nFIVB Specific Rules" },
      { pageNumber: 89, text: "1.1 DIMENSIONS\nFIVB competition free zones are different." },
      { pageNumber: 91, text: "4.3 EQUIPMENT\n4.3.3 Players' jerseys must be numbered from 1 to 20." },
    ], "indoor");
    const text = chunks.map((chunk) => chunk.chunkText).join(" ");
    expect(text).toContain("1 to 99");
    expect(text).toContain("domestic continuation");
    expect(text).not.toContain("1 to 20");
    expect(text).not.toContain("FIVB competition free zones");
    expect(chunks.find((chunk) => chunk.ruleNumber?.startsWith("4"))?.topicTags).toContain("participants");
    const libero = chunks.find((chunk) => chunk.ruleNumber?.startsWith("19"));
    expect(libero?.topicTags).toContain("libero");
    expect(libero?.topicTags).not.toContain("actions");
  });
  it("extracts numbered Indoor sections with topic and rule metadata", () => {
    const chunks = buildRuleIndexChunks([{
      pageNumber: 30,
      text: `12. SERVICE\n12.1 FIRST SERVICE IN A SET\nThe first service of the first set is executed by the team determined by the toss.\n12.4 EXECUTION OF THE SERVICE\nThe ball shall be hit with one hand or any part of the arm after being tossed or released from the hand.`,
    }], "indoor");
    expect(chunks).not.toHaveLength(0);
    expect(chunks[0]).toMatchObject({ ruleset: "standard_indoor", ruleNumber: "12", topic: "service_and_service_order", pageNumber: 30 });
    expect(chunks[0].topicTags).toContain("service_and_service_order");
  });

  it("keeps Beach sources in the Beach ruleset", () => {
    const chunks = buildRuleIndexChunks([{
      pageNumber: 20,
      text: `8 STATES OF PLAY\n8.1 BALL IN PLAY\nThe ball is in play from the moment of the hit of the service authorized by the first referee.\n8.2 BALL OUT OF PLAY\nThe ball is out of play at the moment of the fault whistled by one of the referees.`,
    }], "beach");
    expect(chunks[0]).toMatchObject({ ruleset: "beach", topic: "playing_actions" });
  });

  it("separates 4v4 and 6v6 Rallyball appendix material from standard Indoor rules", () => {
    const chunks = buildRuleIndexChunks([
      { pageNumber: 48, text: "4 v 4 Volleyball: Teams rotate after service. Tripleball is used to increase rallies and player participation." },
      { pageNumber: 49, text: "6 v 6 Tripleball: Requests for substitution can occur only between a three-ball sequence. Tripleball Sequence: service, tossed ball one, tossed ball two." },
    ], "indoor");
    expect(chunks.map((chunk) => chunk.ruleset)).toContain("rallyball_4v4");
    expect(chunks.map((chunk) => chunk.ruleset)).toContain("rallyball_6v6");
    expect(chunks.some((chunk) => chunk.ruleset === "standard_indoor")).toBe(false);
  });

  it("assigns Level 2 officiating topic aliases without duplicating chunks", () => {
    expect(topicTagsForRule("23.2", "indoor", "standard_indoor", "First referee authority")).toEqual(expect.arrayContaining([
      "first_referee_authority", "crew_cooperation", "match_management",
    ]));
    expect(topicTagsForRule("23.2", "beach", "beach", "Second referee responsibility")).toContain("second_referee_responsibilities");
  });
});
