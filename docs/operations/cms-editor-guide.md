# CMS editor guide

**Status:** Active  
**Owner:** Barrels Grenada engineering  
**Last updated:** 2026-12-22

## Grenada Airports Authority news

The Authority answers for every word. Use only confirmed text and pictures.
This section is switched off until release. Publishing here does not yet change
the corporate website.

1. Ask an organisation owner for the **GAA news writer** or **GAA news publisher** role. Choose **Grenada Airports Authority** and open **GAA news**.
2. Add the title, a short summary and the body. Enter the original date as YYYY-MM-DD only when you know it. Leave it blank otherwise.
3. For a cover, choose a GAA image with alt text and a credit. Add missing details in Media first.
4. Save as **Draft** to keep working or **Ready for review** to submit it. A writer can change their own unpublished articles.
5. A publisher can edit any GAA article and change a reviewed article to **Published**. The address follows the title until first publication, then stays fixed.
6. Leave the two scheduling fields empty to show it with the next build of the website and keep it up. A time in them counts from the next build after it, because the website is built and then read. To take it down, change its status to **Draft** and save. Publishers can check the publication log.

## From the Desk posts

For Grenada Meteorological Service (GMS) staff who write "From the Desk" posts in the
CMS (the content editor behind the weather site). It describes what the CMS does
today. The collection is called **Desk updates** in the admin menu, under **GMS
Content**. Technical detail for engineers is in `docs/web/cms-reference.md`; writing style (hooks,
body, bylines) is in the [GMS CMS content guide](gms-cms-content-guide.md).

## What a desk post is

A short post from the forecast office about what it issues, or a service notice. Never
type forecast figures or warnings into it. Paste the product under **Related links**
and tick **Main link** so the site shows the live details.

## Fields

| Field | What it does |
| --- | --- |
| Title | Required, up to 120 characters. |
| About (product or service) | Required. The product or service the post covers (forecasts, tropical weather outlook, hazard bulletins, CAP warnings, marine, aviation, climate and data, service notice, community and education, announcement). Shows as the small label above the headline. |
| Post type (`format`) | Standard (words and a picture), Audio, Video or Chart (the picture is a chart). |
| Media link (`mediaUrl`) | Shown only for Audio and Video, and required for them. Paste a YouTube or Facebook share link for video, a SoundCloud link for audio. The link is checked when you save; a link from another site is refused. The reader presses play to start it. |
| Your role (`authorRole`) | Optional, up to 60 characters, for example "Duty forecaster". Shown after your name on the card. |
| Pin to the top of From the Desk (`pinned`) | Puts the post right after the official forecast cards, ahead of newer posts. Only the newest three pinned posts lead; further pins sort with the other posts by date. Only editors who may manage the homepage can change it. |
| Pin until (`pinUntil`) | Once you tick the pin, choose a date and time in Grenada time or leave it blank to keep the pin until you remove it. Only homepage editors can change this time. |
| Summary | Short text, up to 200 characters. |
| Cover picture | Every desk card shows a picture; the credit comes from the Credit field of the picture in the media library. |
| Related links | Pasted addresses, one marked **Main link**. Blank titles and categories are filled in for you. |
| Include in newsletter | Adds the post to the daily newsletter digest. Only publishers of this section can tick it. |

**Based on:** when the first related link is an issued product, the card shows a
"Based on the ..." line automatically (`basedOn`). You do not type it.

## Card pictures

**GMS Content → Card pictures** holds one standing picture for each kind of card
on the weather homepage: Forecast, Marine Forecast, Tropical Weather Outlook,
Climate Bulletin and Plan your week. It stays when a new issue goes out.

1. Upload the picture to the media library and give it **Alt text** (what a
   screen reader says).
2. Choose it under the card's kind and type the **Credit**. It will not save
   without a credit and Alt text.
3. Optionally set **Show from** and **Show until**.

A pinned desk post about one issue still shows its own picture on that card.
When the pin ends, the post returns to date order and its picture stops
overriding the card picture. The post keeps its own publication schedule.
Outside the dates, or with nothing chosen, the site shows its standard photo.
You need the homepage permission to change these.

- Each card has one slot. A new picture with a later **Show from** replaces the
  current one as soon as you save; the standard photo shows until that time.
- The dates are Grenada time.
- A change shows on the next page load.
- Use a 16:9 picture, at least 1200 x 675 pixels.

As a writer, you can edit your own uploads while no published post or card
uses them. A scheduled card picture counts as in use as soon as you save it.
Ask a content manager to change a picture in use or one you did not upload.

**Show from** and **Show until** decide only when a picture appears on the
homepage. The file is public as soon as you upload it to the media library, so
do not upload a picture that must stay private until a date.

## Social media sharing

Open **Social media sharing** on the post.

- **Approve for social:** only publishers of this section can tick it. Nothing is sent
  to a social platform without it. When the post is published with it ticked, it is
  sent to each platform you chose. Facebook and Instagram are sent automatically once
  live posting is switched on (it is off today: see [social posting](social-live-posting.md));
  WhatsApp Channel, X, YouTube and LinkedIn are copy-and-paste only. If the post has
  already gone out, saving it again does not post it twice.
- **Pictures, one per platform:** Facebook image (1200 x 630 pixels, landscape),
  Instagram image (1080 x 1080 or 1080 x 1350 pixels, square or portrait) and
  WhatsApp Channel image (1200 x 630 pixels, landscape). A platform without its own
  picture uses the **Social image (all platforms)**, and if that is empty, the cover.
- **Text:** each platform has its own text box (X, Facebook, Instagram, LinkedIn,
  WhatsApp Channel). The shared starting caption is only a starting point for you; it
  is not sent.
- **Page sharing picture** (`socialImageUrl`): when someone shares the post's page
  address, the picture shown is the social image, then the cover. This is separate
  from the per-platform pictures.
- A social failure never stops the post from being published.

## Before you publish

1. Fill the required fields above; the CMS tells you what is missing.
2. Paste the related product and tick **Main link**.
3. Add the cover and, for social, the pictures and text.
4. Publishers publish the post and, if wanted, tick **Approve for social**. A post can
   also have optional show-from and take-off times.
