// How to run: import the "Position Sync" sample, add this component to an empty GameObject in an empty
// scene, enter Play mode in two players (or a build + the Editor): press Host in one, paste the ticket
// (or the 6-character connect code) into the other and press Join.
//
// Each player is a cube moving in a circle. Positions go 20 times per second on channel 1, unreliable
// (a lost update is simply replaced by the next one). Chat lines go on channel 0, reliable.
// Position message = 16 bytes: [u32 player][f32 x][f32 y][f32 z], little-endian.
// The host forwards every client's chat and positions to the other clients and uses its peer id as
// "player" (the host itself is player 0).
using System;
using System.Buffers.Binary;
using System.Collections.Generic;
using System.Text;
using UnityEngine;
using Peerova.Unity;

namespace Peerova.Samples
{
    [RequireComponent(typeof(PeerovaBehaviour))]
    public class PositionSyncSample : MonoBehaviour
    {
        const byte ChatChannel = 0;
        const byte PositionChannel = 1;
        const float SendInterval = 0.05f; // 20 Hz

        PeerovaBehaviour _net;
        Transform _me;
        readonly Dictionary<uint, Transform> _others = new Dictionary<uint, Transform>();
        readonly Dictionary<uint, Vector3> _targets = new Dictionary<uint, Vector3>();
        readonly List<string> _log = new List<string>();
        readonly byte[] _packet = new byte[16];
        string _ticket = "", _input = "";
        float _nextSend;

        void Awake()
        {
            _net = GetComponent<PeerovaBehaviour>();
            _me = GameObject.CreatePrimitive(PrimitiveType.Cube).transform;

            _net.OnHostStarted.AddListener(t => { _ticket = t; GUIUtility.systemCopyBuffer = t; Log("hosting; ticket copied to clipboard"); });
            _net.OnRoomCode.AddListener(code => Log("connect code: " + code));
            _net.OnConnected.AddListener(p => Log($"peer {p} connected"));
            _net.OnConnectFailed.AddListener(r => Log("failed: " + r));
            _net.OnDisconnected.AddListener(p =>
            {
                Log($"peer {p} left");
                if (_others.TryGetValue(p, out var t)) { Destroy(t.gameObject); _others.Remove(p); _targets.Remove(p); }
            });
            _net.OnMessage.AddListener(OnMessage);
        }

        void OnMessage(uint peer, byte channel, byte[] data, bool reliable)
        {
            bool host = _net.CurrentRole == PeerovaBehaviour.Role.Host;
            if (channel == ChatChannel)
            {
                string line = host ? $"[peer {peer}] {Encoding.UTF8.GetString(data)}" : Encoding.UTF8.GetString(data);
                Log(line);
                if (host) Forward(peer, Encoding.UTF8.GetBytes(line), ChatChannel, true);
            }
            else if (channel == PositionChannel && data.Length == 16)
            {
                // Host: the sender is the player. Client: the host tells us whose position it is.
                uint player = host ? peer : BinaryPrimitives.ReadUInt32LittleEndian(data);
                var pos = new Vector3(ReadFloat(data, 4), ReadFloat(data, 8), ReadFloat(data, 12));
                _targets[player] = pos;
                if (host)
                {
                    var fwd = (byte[])data.Clone();
                    BinaryPrimitives.WriteUInt32LittleEndian(fwd, peer);
                    Forward(peer, fwd, PositionChannel, false);
                }
            }
        }

        void Forward(uint from, byte[] data, byte channel, bool reliable)
        {
            foreach (var p in _net.Peers) if (p != from) _net.Send(p, data, channel, reliable);
        }

        void Update()
        {
            // Move the local cube in a circle.
            float t = Time.time;
            _me.position = new Vector3(Mathf.Cos(t) * 3f, 0f, Mathf.Sin(t) * 3f);

            if (_net.Peers.Count > 0 && Time.time >= _nextSend)
            {
                _nextSend = Time.time + SendInterval;
                BinaryPrimitives.WriteUInt32LittleEndian(_packet, 0);
                WriteFloat(_packet, 4, _me.position.x);
                WriteFloat(_packet, 8, _me.position.y);
                WriteFloat(_packet, 12, _me.position.z);
                foreach (var p in _net.Peers) _net.Send(p, _packet, PositionChannel, false);
            }

            // Smoothly move remote cubes toward their last received position.
            foreach (var kv in _targets)
            {
                if (!_others.TryGetValue(kv.Key, out var cube))
                {
                    cube = GameObject.CreatePrimitive(PrimitiveType.Cube).transform;
                    _others[kv.Key] = cube;
                }
                cube.position = Vector3.Lerp(cube.position, kv.Value, Mathf.Min(1f, Time.deltaTime * 15f));
            }
        }

        void OnGUI()
        {
            GUILayout.BeginArea(new Rect(10, 10, 560, 600));
            GUILayout.Label($"peerova {Library.Version}  role={_net.CurrentRole}  peers={_net.Peers.Count}  code={_net.RoomCode ?? "-"}");
            GUILayout.BeginHorizontal();
            if (GUILayout.Button("Host", GUILayout.Width(80))) _net.Host();
            _ticket = GUILayout.TextField(_ticket);
            if (GUILayout.Button("Join", GUILayout.Width(80)))
            {
                try { _net.Join(_ticket); } catch (Exception e) { Log("join failed: " + e.Message); }
            }
            GUILayout.EndHorizontal();
            GUILayout.BeginHorizontal();
            _input = GUILayout.TextField(_input);
            if (GUILayout.Button("Send", GUILayout.Width(80)) && _input.Length > 0)
            {
                _net.Broadcast(Encoding.UTF8.GetBytes(_net.CurrentRole == PeerovaBehaviour.Role.Host ? "[host] " + _input : _input), ChatChannel, true);
                Log("[me] " + _input);
                _input = "";
            }
            GUILayout.EndHorizontal();
            foreach (var line in _log) GUILayout.Label(line);
            GUILayout.EndArea();
        }

        void Log(string s) { _log.Add(s); if (_log.Count > 20) _log.RemoveAt(0); }

        static float ReadFloat(byte[] b, int at) => BitConverter.Int32BitsToSingle(BinaryPrimitives.ReadInt32LittleEndian(b.AsSpan(at)));
        static void WriteFloat(byte[] b, int at, float v) => BinaryPrimitives.WriteInt32LittleEndian(b.AsSpan(at), BitConverter.SingleToInt32Bits(v));
    }
}
