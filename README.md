# Kagami Mount Lab

<p align="center">
  <img src="./banner.jpg" alt="Kagami Mount Lab" width="100%">
</p>

A KernelSU metamodule powered by **Kasumi Next’s kernel-level VFS engine** for systemless module mounting and hosts-based ad blocking on supported kernels. OverlayFS and Magic Mount are also available where supported.

[Stable releases](https://github.com/tr1ckyv2/Kagami-mount-lab/releases) · [Telegram CI builds](https://t.me/tr1ckyscrappylab) · [Discussion](https://t.me/tr1ckyscrappyworks) · [Actions](https://github.com/tr1ckyv2/Kagami-mount-lab/actions)

## Quick start

1. On a supported **Android GKI device**, download the stable **ARM64 module ZIP** from Releases.
2. Install it through a metamodule-capable manager, reboot, and open Kagami’s WebUI.

**Upgrading from the original `kagami` module?** Back up your settings, uninstall the original module, and reboot before installing Kagami Mount Lab.

## Highlights

- **Mounts and Hosts:** Per-module mounting, configurable blocklists, and scheduled updates.
- **Crystal Glass WebUI:** Night Sky theme, custom wallpapers, optional blur, and nine offline languages.
- **Recovery and diagnostics:** Bootloop protection, conflict checks, configuration checkpoints, and opt-in TXT reports.
- **Experimental QA workspaces:** Separate app data through Android’s own user isolation.

[What’s new in v0.1.9](./release-notes/v0.1.9.md)

## Documentation

- [Installation, Hosts and DNS, recovery, and source builds](./docs/usage-and-build.md)
- [Kasumi Next compatibility](./module/kasumi/README.md) · [Mount diagnostics](./docs/mount-diagnostics.md) · [Android QA workspaces](./docs/android-qa-workspaces.md)
- [WebUI kernel diagnostics and privacy](./docs/mount-diagnostics.md#kernel-compatibility-in-the-webui)
- [KernelSU update feed](./update.json)

## Credits

[tr1ckyv2](https://github.com/tr1ckyv2) maintains Kagami Mount Lab. Based on [Kagami](https://github.com/Rouyashiki/Kagami) by [Anatdx](https://git.anatdx.com/Anatdx/kagami), with original WebUI work by [KOWX712](https://github.com/KOWX712) and YukiZygisk. Thanks to the Kasumi, YukiSU, and KernelSU contributors.

### Theme and wallpaper attribution

- **Liquid Glass V2 / Night Sky Glass:** Design credit to [LyraVoid / FinaSU](https://github.com/LyraVoid/FinaSU). Kagami adapted the glass surfaces, blur and navigation for its WebUI. See [FinaSU’s source-code license](https://github.com/LyraVoid/FinaSU#license) for the scope of the upstream code terms.
- **Night Sky wallpaper** ([`webui/night-sky.webp`](./webui/night-sky.webp)): Source credit to LyraVoid / FinaSU for the theme distribution. The original artwork author and the license for this specific image have not been verified. The [FinaSU documentation’s CC BY 4.0 notice](https://fina.mysqil.com/en/guide/intro/#copyright) is not evidence of a license for this artwork.

## License

Kagami Mount Lab’s [Apache-2.0 license](./LICENSE) is unchanged. Third-party material retains its own terms; attribution does not grant permission to reuse or redistribute it.
