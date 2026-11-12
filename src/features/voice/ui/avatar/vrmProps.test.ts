// The props the owner's pack clips use (vrmProps.ts), as the pack's README places them.
import { describe, expect, it } from "vitest";
import { SCENE_CLIPS } from "../../model/gestures";
import { WORK_LOOPS } from "../../model/workGestures";
import { DESK_LAPTOP_Z, PROPS_FOR, propsForClip } from "./vrmProps";

describe("the pack's props", () => {
  it("puts the desk set under the desk clips, pushing the laptop back while she dozes", () => {
    expect(propsForClip("/r/voice/clips/desk_typing.vrma")).toEqual([{ prop: "desk" }]);
    expect(propsForClip("C:\\r\\voice\\clips\\Desk_Thinking.vrma")).toEqual([{ prop: "desk" }]);
    const sleepy = propsForClip("/r/desk_sleepy.vrma")[0];
    expect(sleepy).toEqual({ prop: "desk", laptopZ: 0.68 });
    expect(sleepy?.prop === "desk" && sleepy.laptopZ! > DESK_LAPTOP_Z).toBe(true);
  });

  it("gives the floor laptop clip its laptop, the cross-legged one its cushion, and the phone clip a phone", () => {
    expect(propsForClip("/r/floor_laptop.vrma")).toEqual([{ prop: "lapLaptop" }]);
    expect(propsForClip("/r/floor_crosslegged.vrma")).toEqual([{ prop: "cushion" }]);
    expect(propsForClip("/r/phone_scroll.vrma")).toEqual([{ prop: "phone" }]);
  });

  it("shows nothing for a standing clip, or with none playing", () => {
    expect(propsForClip("/r/wave_hello.vrma")).toEqual([]);
    expect(propsForClip("/r/floor_hug_knees.vrma")).toEqual([]);
    expect(propsForClip(null)).toEqual([]);
  });

  it("names only the pack's own clips, and every work loop that sits at a desk or holds something has its prop", () => {
    for (const clip of Object.keys(PROPS_FOR)) expect(SCENE_CLIPS.has(clip), clip).toBe(true);
    for (const clip of ["desk_typing", "desk_thinking", "floor_laptop", "phone_scroll"]) {
      expect(Object.values(WORK_LOOPS)).toContain(clip);
      expect(PROPS_FOR[clip]?.length, clip).toBeGreaterThan(0);
    }
  });
});
