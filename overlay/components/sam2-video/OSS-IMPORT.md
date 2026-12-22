# Aliyun OSS bucket inside CVAT (2026-12-21)

## What was configured

The bucket `oss-pai-zcwendo-op-cq` (cn-chengdu) is registered as a **native
CVAT Cloud Storage**, so its files can be browsed and imported from CVAT
itself.

1. **virtual-hosted addressing** — CVAT's boto3 client defaults to path-style
   S3 URLs, which Aliyun OSS rejects (`SecondLevelDomainForbidden`). A shared
   AWS config mounted at `/home/django/.aws/config` in `cvat_server` and every
   `cvat_worker_*` sets:

   ```ini
   [default]
   s3 =
       addressing_style = virtual
   ```

   `AWS_CONFIG_FILE=/home/django/.aws/config` points boto3 at it
   (`docker-compose.override.yml`; host file `aws-config/config`, mode 0600).
2. **Cloud Storage record #1** — created through `POST /api/cloudstorages` with
   `provider_type=AWS_S3_BUCKET`, `resource=oss-pai-zcwendo-op-cq`,
   `credentials_type=KEY_SECRET_KEY_PAIR`, and
   `specific_attributes=region=cn-chengdu&endpoint_url=https://oss-cn-chengdu.aliyuncs.com`
   (CVAT 2.80's AWS provider accepts a custom `endpoint_url`, which is what
   makes Aliyun OSS work). Status: **AVAILABLE**.

   The RAM AccessKey pair is stored in CVAT's database as part of the storage
   credentials (not in this repo). It was originally provided in chat on
   2026-11-04 and is still active — rotate it whenever convenient and update
   the storage via Cloud Storages → Update.

## Using it from the UI

Two entry points, both native CVAT API calls:

* **Tasks page → 「从 OSS 桶导入」** (right of the `+` button, injected by
  `components/sam2-video/oss-import.js`; styled with CVAT's Ant Design scope
  class and placed on the same 32 px toolbar line): browse folders/files
  (`/api/cloudstorages/1/content-v2`), tick videos **or a whole folder**
  (e.g. `原始图片/`), click 「导入选中文件」.
  While importing the dialog shows a progress bar, current item, server phase,
  elapsed time and a log; for multiple items the bar is determinate
  (completed/total), for one item CVAT reports no numeric progress so the bar
  is indeterminate while the phase/elapsed text ticks every second.
  Each file becomes a task named after the file, with:
  - the 14 Mask labels copied from task #2,
  - image_quality 70, chunk 72, lexicographical, zip chunks + cache,
  - video → interpolation mode, whole clip as **one job**;
  - progress and created task ids in the dialog log.
* **CVAT native**: Tasks → `+` → *Create a new task* → **Cloud storage** tab →
  select the storage → browse → select files → submit.

Browse-only: the Cloud Storages page lists the storage (status AVAILABLE); the
folder browser lives in the import dialog / task creation dialog.

## Verification (2026-12-21)

| Case | Result |
|---|---|
| `head_bucket` + list in a scratch container with the AWS config | 200, keys listed |
| `GET /api/cloudstorages/1/content-v2` | root folders: endo-op test, frames_wh, 原始图片, 已处理视频, 截取后选取最终标注原图, 手术视频2 |
| Native API import of 3 small JPGs (`原始图片/0001..0003.jpg`) | task 31: 3 frames, 1 job, frame fetch ok (deleted afterwards) |
| UI dialog on `/tasks` | button visible, folders browsed, 3 images ticked and imported → tasks #32–34 created with the 14 labels, 1 job each (deleted afterwards) |
| UI dialog with video `手术视频2/20260602185008-8.mp4` (435 MB) via API path | task 35: **7,259 frames, interpolation, 1 job**, 148 s (deleted afterwards) |
| Folder `原始图片/` (1071 JPGs) through the UI dialog checkbox | task 37: **1071 frames, annotation mode, 1 job**, 18 s; first frame name `原始图片/0001.jpg` (deleted afterwards) |
| Progress UI (2026-12-22) | bar visible and indeterminate during a single folder, text `已完成 0/1 · 当前 原始图片/ · 处理中 (0s) · 已用 1s` → updates each second with phase (`Task is being saved in database`) → `全部完成 1/1 · 总用时 20s`; import button disabled with no selection; task #40 created (deleted) |

No existing task was modified (Task list after cleanup: same 11 tasks).

## Notes / limits

* Import time is dominated by downloading from OSS into CVAT; a 435 MB video
  took ~2.5 min. The 3 GB clips in `手术视频2/` will be much slower and use
  ~3 GB each of CVAT storage.
* `手术视频2/` has 23 mp4 files not imported yet (plus other prefixes such as
  `截取后选取最终标注原图/`: 6012 PNG frames).
* The Cloud Storage is owned by `cvatadmin`, no organization.
* Base UI image `cvat/ui:sam2-video-v1` had been pruned from Docker; it was
  rebuilt from `cvat/ui:v2.80.0` before building the new UI image
  `cvat/ui:sam2-multi-gpu-v14-oss-progress` (script cache `oss-import.js?v=4`).
