import * as migration_20260906_203710_initial from "./20260906_203710_initial";
import * as migration_20260910_184226 from "./20260910_184226";
import * as migration_20260910_224049_content_placement from "./20260910_224049_content_placement";
import * as migration_20260919_000000_content_section from "./20260919_000000_content_section";
import * as migration_20260919_010000_cms_permissions from "./20260919_010000_cms_permissions";
import * as migration_20260919_020000_social_enabled_platforms from "./20260919_020000_social_enabled_platforms";
import * as migration_20260919_030000_content_published_at from "./20260919_030000_content_published_at";
import * as migration_20260919_040000_fix_version_social_platforms from "./20260919_040000_fix_version_social_platforms";
import * as migration_20260923_170000_editorial_links from "./20260923_170000_editorial_links";
import * as migration_20260929_210000_editorial_collections from "./20260929_210000_editorial_collections";
import * as migration_20260929_212041_questions from "./20260929_212041_questions";
import * as migration_20260929_214026_homepage_settings from "./20260929_214026_homepage_settings";
import * as migration_20260929_215017_discover from "./20260929_215017_discover";
import * as migration_20260929_220653_reports_and_imagery_to_fastapi from "./20260929_220653_reports_and_imagery_to_fastapi";
import * as migration_20260930_211540_homepage_section_copy from "./20260930_211540_homepage_section_copy";
import * as migration_20260930_214145_editorial_reports_and_live from "./20260930_214145_editorial_reports_and_live";
import * as migration_20261028_214119_gms_content_schema from "./20261028_214119_gms_content_schema";
import * as migration_20261028_214120_gms_content_data from "./20261028_214120_gms_content_data";
import * as migration_20261028_220706_related_links_paste from "./20261028_220706_related_links_paste";
import * as migration_20261028_223907_social_image from "./20261028_223907_social_image";
import * as migration_20261029_023326_publication_log_and_scheduling from "./20261029_023326_publication_log_and_scheduling";
import * as migration_20261029_030000_duty_note_to_live_posts from "./20261029_030000_duty_note_to_live_posts";
import * as migration_20261029_095750_newsletter_and_social_ticks from "./20261029_095750_newsletter_and_social_ticks";
import * as migration_20261029_150427_author_name_and_desk_cover from "./20261029_150427_author_name_and_desk_cover";
import * as migration_20261101_172726_desk_post_types from "./20261101_172726_desk_post_types";
import * as migration_20261102_101957_desk_pin_and_platform_images from "./20261102_101957_desk_pin_and_platform_images";
import * as migration_20261222_001655_card_pictures from "./20261222_001655_card_pictures";
import * as migration_20261222_044728_media_uploader from "./20261222_044728_media_uploader";
import * as migration_20261222_211901_desk_pin_until from "./20261222_211901_desk_pin_until";
import * as migration_20270101_163124_tenants_and_signal from "./20270101_163124_tenants_and_signal";
import * as migration_20270101_212650_signal_picture_licence from "./20270101_212650_signal_picture_licence";
import * as migration_20270102_064414_gaa_news from "./20270102_064414_gaa_news";

export const migrations = [
  {
    up: migration_20260906_203710_initial.up,
    down: migration_20260906_203710_initial.down,
    name: "20260906_203710_initial",
  },
  {
    up: migration_20260910_184226.up,
    down: migration_20260910_184226.down,
    name: "20260910_184226",
  },
  {
    up: migration_20260910_224049_content_placement.up,
    down: migration_20260910_224049_content_placement.down,
    name: "20260910_224049_content_placement",
  },
  {
    up: migration_20260919_000000_content_section.up,
    down: migration_20260919_000000_content_section.down,
    name: "20260919_000000_content_section",
  },
  {
    up: migration_20260919_010000_cms_permissions.up,
    down: migration_20260919_010000_cms_permissions.down,
    name: "20260919_010000_cms_permissions",
  },
  {
    up: migration_20260919_020000_social_enabled_platforms.up,
    down: migration_20260919_020000_social_enabled_platforms.down,
    name: "20260919_020000_social_enabled_platforms",
  },
  {
    up: migration_20260919_030000_content_published_at.up,
    down: migration_20260919_030000_content_published_at.down,
    name: "20260919_030000_content_published_at",
  },
  {
    up: migration_20260919_040000_fix_version_social_platforms.up,
    down: migration_20260919_040000_fix_version_social_platforms.down,
    name: "20260919_040000_fix_version_social_platforms",
  },
  {
    up: migration_20260923_170000_editorial_links.up,
    down: migration_20260923_170000_editorial_links.down,
    name: "20260923_170000_editorial_links",
  },
  {
    up: migration_20260929_210000_editorial_collections.up,
    down: migration_20260929_210000_editorial_collections.down,
    name: "20260929_210000_editorial_collections",
  },
  {
    up: migration_20260929_212041_questions.up,
    down: migration_20260929_212041_questions.down,
    name: "20260929_212041_questions",
  },
  {
    up: migration_20260929_214026_homepage_settings.up,
    down: migration_20260929_214026_homepage_settings.down,
    name: "20260929_214026_homepage_settings",
  },
  {
    up: migration_20260929_215017_discover.up,
    down: migration_20260929_215017_discover.down,
    name: "20260929_215017_discover",
  },
  {
    up: migration_20260929_220653_reports_and_imagery_to_fastapi.up,
    down: migration_20260929_220653_reports_and_imagery_to_fastapi.down,
    name: "20260929_220653_reports_and_imagery_to_fastapi",
  },
  {
    up: migration_20260930_211540_homepage_section_copy.up,
    down: migration_20260930_211540_homepage_section_copy.down,
    name: "20260930_211540_homepage_section_copy",
  },
  {
    up: migration_20260930_214145_editorial_reports_and_live.up,
    down: migration_20260930_214145_editorial_reports_and_live.down,
    name: "20260930_214145_editorial_reports_and_live",
  },
  {
    up: migration_20261028_214119_gms_content_schema.up,
    down: migration_20261028_214119_gms_content_schema.down,
    name: "20261028_214119_gms_content_schema",
  },
  {
    up: migration_20261028_214120_gms_content_data.up,
    down: migration_20261028_214120_gms_content_data.down,
    name: "20261028_214120_gms_content_data",
  },
  {
    up: migration_20261028_220706_related_links_paste.up,
    down: migration_20261028_220706_related_links_paste.down,
    name: "20261028_220706_related_links_paste",
  },
  {
    up: migration_20261028_223907_social_image.up,
    down: migration_20261028_223907_social_image.down,
    name: "20261028_223907_social_image",
  },
  {
    up: migration_20261029_023326_publication_log_and_scheduling.up,
    down: migration_20261029_023326_publication_log_and_scheduling.down,
    name: "20261029_023326_publication_log_and_scheduling",
  },
  {
    up: migration_20261029_030000_duty_note_to_live_posts.up,
    down: migration_20261029_030000_duty_note_to_live_posts.down,
    name: "20261029_030000_duty_note_to_live_posts",
  },
  {
    up: migration_20261029_095750_newsletter_and_social_ticks.up,
    down: migration_20261029_095750_newsletter_and_social_ticks.down,
    name: "20261029_095750_newsletter_and_social_ticks",
  },
  {
    up: migration_20261029_150427_author_name_and_desk_cover.up,
    down: migration_20261029_150427_author_name_and_desk_cover.down,
    name: "20261029_150427_author_name_and_desk_cover",
  },
  {
    up: migration_20261101_172726_desk_post_types.up,
    down: migration_20261101_172726_desk_post_types.down,
    name: "20261101_172726_desk_post_types",
  },
  {
    up: migration_20261102_101957_desk_pin_and_platform_images.up,
    down: migration_20261102_101957_desk_pin_and_platform_images.down,
    name: "20261102_101957_desk_pin_and_platform_images",
  },
  {
    up: migration_20261222_001655_card_pictures.up,
    down: migration_20261222_001655_card_pictures.down,
    name: "20261222_001655_card_pictures",
  },
  {
    up: migration_20261222_044728_media_uploader.up,
    down: migration_20261222_044728_media_uploader.down,
    name: "20261222_044728_media_uploader",
  },
  {
    up: migration_20261222_211901_desk_pin_until.up,
    down: migration_20261222_211901_desk_pin_until.down,
    name: "20261222_211901_desk_pin_until",
  },
  {
    up: migration_20270101_163124_tenants_and_signal.up,
    down: migration_20270101_163124_tenants_and_signal.down,
    name: "20270101_163124_tenants_and_signal",
  },
  {
    up: migration_20270101_212650_signal_picture_licence.up,
    down: migration_20270101_212650_signal_picture_licence.down,
    name: "20270101_212650_signal_picture_licence",
  },
  {
    up: migration_20270102_064414_gaa_news.up,
    down: migration_20270102_064414_gaa_news.down,
    name: "20270102_064414_gaa_news",
  },
];
