import { test } from "node:test";
import assert from "node:assert/strict";
import { cardPhotoUrls, resolvePhotoBase } from "./cardPhotos.ts";

test("builds front and back URLs from (photoBase, userId, cardId)", () => {
  assert.deepEqual(cardPhotoUrls("https://photos.example/p", "u1", "c1"), {
    front: "https://photos.example/p/u1/c1/front.jpg",
    back: "https://photos.example/p/u1/c1/back.jpg",
  });
});

test("a trailing slash on the base does not double up", () => {
  assert.equal(cardPhotoUrls("https://photos.example/p/", "u1", "c1")?.front, "https://photos.example/p/u1/c1/front.jpg");
});

test("ids are URL-encoded", () => {
  assert.equal(cardPhotoUrls("https://x.example", "a b", "c/1")?.back, "https://x.example/a%20b/c%2F1/back.jpg");
});

test("no base, user or card: null, so the page shows the placeholders", () => {
  assert.equal(cardPhotoUrls("", "u1", "c1"), null);
  assert.equal(cardPhotoUrls("  ", "u1", "c1"), null);
  assert.equal(cardPhotoUrls(undefined, "u1", "c1"), null);
  assert.equal(cardPhotoUrls("https://photos.example/p", null, "c1"), null);
  assert.equal(cardPhotoUrls("https://photos.example/p", "u1", undefined), null);
});

test("resolvePhotoBase: public var wins, else the server one, else empty", () => {
  assert.equal(resolvePhotoBase("https://pub.example/", "https://server.example"), "https://pub.example");
  assert.equal(resolvePhotoBase(undefined, "https://server.example/photos/"), "https://server.example/photos");
  assert.equal(resolvePhotoBase("", " "), "");
  assert.equal(resolvePhotoBase(undefined, undefined), "");
});

test("an unresolved base yields no URLs (placeholder path)", () => {
  assert.equal(cardPhotoUrls(resolvePhotoBase(undefined, undefined), "u1", "c1"), null);
});
