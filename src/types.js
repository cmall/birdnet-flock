/**
 * Shared type definitions for the bird-background system.
 * These are JSDoc typedefs (no runtime cost) mirroring the project spec so the
 * whole worker is type-checked via `npm run typecheck` without a build step.
 *
 * @module types
 */

/**
 * A single raw detection as reported by a detector source.
 * @typedef {Object} BirdDetection
 * @property {string} [id]
 * @property {string} commonName
 * @property {string} [scientificName]
 * @property {string} detectedAt        ISO-8601 timestamp
 * @property {number} [confidence]      0..1
 * @property {string} [source]
 */

/**
 * Aggregated per-species result over a lookback window.
 * @typedef {Object} RecentBird
 * @property {string} speciesKey
 * @property {string} commonName
 * @property {string} [scientificName]
 * @property {number} detectionCount
 * @property {string} firstDetectedAt
 * @property {string} lastDetectedAt
 * @property {number} [highestConfidence]
 */

/**
 * @typedef {"missing"|"queued"|"generating"|"processing"|"ready"|"failed"|"rejected"} BirdAssetStatus
 */

/**
 * @typedef {"small-perching-bird"|"medium-perching-bird"|"large-perching-bird"|"ground-hopper"|"woodpecker"|"hummingbird"|"crow-or-jay"|"raptor"|"waterfowl"|"generic-bird"} BirdAnimationProfile
 */

/**
 * Persistent record for one generated (or in-flight) bird asset.
 * @typedef {Object} BirdAsset
 * @property {string} speciesKey
 * @property {string} commonName
 * @property {string} [scientificName]
 * @property {string} styleKey
 * @property {number} styleVersion
 * @property {number} assetVersion
 * @property {BirdAssetStatus} status
 * @property {string} [sourceImageUrl]
 * @property {string} [processedImageUrl]
 * @property {string} [thumbnailUrl]
 * @property {string[]} [sameDrawingAs]  earlier published versions of this very drawing (e.g. before its ground was removed); poses drawn from them still match
 * @property {number} [width]
 * @property {number} [height]
 * @property {number} [baseline]        0..1 fraction of height where the feet sit
 * @property {"auto"|"manual"} [baselineSource]  detected from the image, or set by hand on the admin site
 * @property {number} [relativeScale]   render scale relative to a reference bird
 * @property {"left"|"right"} [defaultFacing]
 * @property {BirdAnimationProfile} [animationProfile]
 * @property {string} [provider]
 * @property {string} [model]
 * @property {number} [promptVersion]
 * @property {string} [errorMessage]
 * @property {"unreviewed"|"approved"|"rejected"} [reviewStatus]
 * @property {number} [retryCount]
 * @property {string} [nextRetryAt]
 * @property {string} createdAt
 * @property {string} updatedAt
 */

/**
 * @typedef {Object} AnimationProfileConfig
 * @property {Array<"ground"|"low-branch"|"high-branch"|"tree-trunk"|"feeder"|"sky"|"water">} habitats
 * @property {number} minScale
 * @property {number} maxScale
 * @property {"bob"|"hop"|"peck"|"hover"|"cling"|"glide"|"perch"} movementStyle
 * @property {number} movementFrequency
 * @property {"fade"|"hop-in"|"fly-in"|"static"} enterExitBehavior
 * @property {[number, number]} preferredDurationSeconds
 */

/**
 * @typedef {Object} BirdImageGenerationRequest
 * @property {string} commonName
 * @property {string} [scientificName]
 * @property {string} styleKey
 * @property {number} styleVersion
 * @property {string} prompt
 * @property {string} [requestId]
 */

/**
 * @typedef {Object} BirdImageGenerationResult
 * @property {string} provider
 * @property {string} model
 * @property {Buffer} [imageBuffer]
 * @property {string} [imageUrl]
 * @property {string} [revisedPrompt]
 */

/**
 * @typedef {Object} BirdImageProvider
 * @property {string} name
 * @property {(request: BirdImageGenerationRequest) => Promise<BirdImageGenerationResult>} generateBirdImage
 */

/**
 * One placed bird in the rendered scene. Coordinates are viewport percentages so
 * the layout is responsive; the worker precomputes these deterministically.
 * @typedef {Object} BirdSceneItem
 * @property {string} id
 * @property {string} speciesKey
 * @property {string} commonName
 * @property {string} [assetUrl]
 * @property {BirdAnimationProfile} fallbackProfile
 * @property {number} xPercent
 * @property {number} yPercent
 * @property {number} scale
 * @property {"left"|"right"} facing
 * @property {number} layer
 * @property {number} delaySeconds
 * @property {number} durationSeconds
 * @property {string} movementStyle
 * @property {number} opacity
 * @property {string} [zone]
 */

/**
 * The manifest written to disk and fetched by the frontend.
 * @typedef {Object} SceneManifest
 * @property {string} generatedAt
 * @property {number} windowHours
 * @property {string} styleKey
 * @property {number} styleVersion
 * @property {string} seed
 * @property {Array<RecentBird & {assetStatus: BirdAssetStatus, assetUrl?: string, thumbnailUrl?: string, baseline?: number, relativeScale?: number, animationProfile: BirdAnimationProfile}>} birds
 * @property {BirdSceneItem[]} scene
 */

export {};
