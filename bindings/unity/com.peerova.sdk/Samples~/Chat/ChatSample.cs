// How to run: add this component to an empty GameObject (it adds a PeerovaBehaviour automatically), enter
// Play mode in two players, press Host in one (the ticket is copied to the clipboard), paste the ticket or
// the 6-character connect code into the other and press Join. Chat lines are sent reliably on channel 0.
using System.Collections.Generic;
using System.Text;
using UnityEngine;
using Peerova.Unity;

namespace Peerova.Samples
{
    [RequireComponent(typeof(PeerovaBehaviour))]
    public class ChatSample : MonoBehaviour
    {
        PeerovaBehaviour _net;
        string _ticket = "";
        string _input = "";
        readonly List<string> _log = new List<string>();

        void Awake()
        {
            _net = GetComponent<PeerovaBehaviour>();
            _net.OnHostStarted.AddListener(t => { _ticket = t; GUIUtility.systemCopyBuffer = t; Log("hosting, ticket copied to clipboard"); });
            _net.OnConnected.AddListener(p => Log($"peer {p} connected"));
            _net.OnDisconnected.AddListener(p => Log($"peer {p} left"));
            _net.OnConnectFailed.AddListener(r => Log("failed: " + r));
            _net.OnMessage.AddListener((peer, ch, data, reliable) =>
            {
                string text = Encoding.UTF8.GetString(data);
                Log($"[{peer}] {text}");
                // Host forwards chat lines to the other clients.
                if (_net.CurrentRole == PeerovaBehaviour.Role.Host)
                    foreach (var p in _net.Peers) if (p != peer) _net.Send(p, data, ch, reliable);
            });
        }

        void Log(string s) { _log.Add(s); if (_log.Count > 20) _log.RemoveAt(0); }

        void OnGUI()
        {
            GUILayout.BeginArea(new Rect(10, 10, 520, 600));
            GUILayout.Label($"peerova {Library.Version}  role={_net.CurrentRole}  peers={_net.Peers.Count}");
            GUILayout.BeginHorizontal();
            if (GUILayout.Button("Host", GUILayout.Width(80))) _net.Host();
            _ticket = GUILayout.TextField(_ticket);
            if (GUILayout.Button("Join", GUILayout.Width(80)))
            {
                try { _net.Join(_ticket); } catch (System.Exception e) { Log("join failed: " + e.Message); }
            }
            GUILayout.EndHorizontal();
            GUILayout.BeginHorizontal();
            _input = GUILayout.TextField(_input);
            if (GUILayout.Button("Send", GUILayout.Width(80)) && _input.Length > 0)
            {
                _net.Broadcast(Encoding.UTF8.GetBytes(_input), 0, true);
                Log("[me] " + _input);
                _input = "";
            }
            GUILayout.EndHorizontal();
            foreach (var line in _log) GUILayout.Label(line);
            GUILayout.EndArea();
        }
    }
}
