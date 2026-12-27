import { fireEvent, render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { Camera, Project } from "../api/types";
import { CamPicture } from "./CameraCard";

const camera = { id: "c1", label: "Cam 1", recordings: [{ id: "r1", proxy_path: "/p/r1.mp4" }] } as unknown as Camera;
const project = { id: "p1", cameras: [camera] } as unknown as Project;

describe("CamPicture", () => {
  it("shimmers until the picture has loaded, then shows it", () => {
    const { container } = render(<CamPicture project={project} camera={camera} />);
    const box = container.querySelector(".cam-pic")!;
    expect(box).toHaveClass("pic-loading");
    fireEvent.load(box.querySelector("img")!);
    expect(box).not.toHaveClass("pic-loading");
  });
  it("has no shimmer without a preview or files that play (nothing is coming)", () => {
    const none = { ...camera, recordings: [{ id: "r1", proxy_path: null, files: [], media: [] }] } as unknown as Camera;
    const { container } = render(<CamPicture project={project} camera={none} />);
    expect(container.querySelector(".cam-pic")).not.toHaveClass("pic-loading");
  });
});
