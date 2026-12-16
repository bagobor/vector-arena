# Vector Arena

[Play](https://bagobor.github.io/vector-arena/) · [Watch an AI match](https://bagobor.github.io/vector-arena/watch.html) · [Level lab](https://bagobor.github.io/vector-arena/lab.html)

Command three machines in a turn-based tabletop game. Choose a machine, preview a move or an attack, then confirm your turn.

## Multiplayer on GitHub Pages

1. Open Play and choose **Rooms**. Enter a name and select **Create room**.
2. Share the invite link or the six-character code. Up to three friends can join through **Rooms** on the same site.
3. Select **Start match** after everyone joins. AI takes the remaining seats. In Quest Browser, each player can now choose **Quest XR** to enter passthrough or VR.

Keep the host tab open and the device awake. Closing or reloading the host tab ends the room. A guest can refresh the same tab to rejoin within a minute.

## How it connects

GitHub Pages serves the lobby, game, and simulation worker. The existing signaling service exchanges connection details for room creation, joining and reconnection. Each guest connects to the host over a WebRTC data channel. The host device resolves turns and controls the AI.

Try the same Wi-Fi if a network blocks direct connections. This build has no TURN relay.
