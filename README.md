# Vector Arena

[Play](https://bagobor.github.io/vector-arena/) · [Watch an AI match](https://bagobor.github.io/vector-arena/watch.html) · [Level lab](https://bagobor.github.io/vector-arena/lab.html)

Command three machines in a turn-based tabletop game. Choose a machine, preview a move or an attack, then confirm your turn.

## Multiplayer on GitHub Pages

1. Open Play and choose **Rooms**. Enter a name and select **Create room**.
2. Share the invite link or the six-character code. Up to three friends can join through **Rooms** on the same site.
3. Select **Start match** after everyone joins. AI takes the remaining seats. In Quest Browser, each player can now choose **Quest XR** to enter passthrough or VR.

Keep the host tab open and the device awake. Closing or reloading the host tab ends the room. A guest can refresh the same tab to rejoin within a minute.

## One physical table on Quest

On the host, check **Same physical table** before creating the room. Use the same [Quest page](https://bagobor.github.io/vector-arena/xr.html) on all headsets. After the match starts, choose **Quest XR** and **Enter passthrough**. The host places and resizes the board. Each player sees their controls along the nearest edge.

Automatic alignment depends on [experimental Quest Shared Spaces](https://github.com/cabanier/shared-spaces). If headsets disagree, place two physical marks on the table. A is the center and B is at least 20 cm toward the Cyan side. The host selects **Two marks** in Table setup, followed by each guest who needs calibration. Point and pinch at A, then B, in the same order. Without a detected surface, pinch with your index fingertip on each mark.

The host sends the board's relative position, orientation, size and alignment reference to the guests. Personal saved anchors stay local. Leave the setting off for remote play.

## How it connects

GitHub Pages serves the lobby, game, and simulation worker. The existing signaling service exchanges connection details for room creation, joining and reconnection. Each guest connects to the host over a WebRTC data channel. The host device resolves turns and controls the AI.

Try the same Wi-Fi if a network blocks direct connections. This build has no TURN relay.
