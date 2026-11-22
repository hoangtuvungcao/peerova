// Drives two PeerovaBehaviour instances (host + join) by calling Update() like Unity's player loop.
using System;
using System.Diagnostics;
using System.Text;
using System.Threading;
using Peerova.Unity;

static class Program
{
    static readonly System.Reflection.MethodInfo UpdateM = typeof(PeerovaBehaviour).GetMethod("Update", System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.NonPublic);
    static void Tick(PeerovaBehaviour b) => UpdateM.Invoke(b, null);

    static int Main()
    {
        var host = new PeerovaBehaviour { upnp = false, keyFile = $"peerova-unity-stub-{Guid.NewGuid():N}.key" };
        var join = new PeerovaBehaviour();
        string ticket = null; uint hostSidePeer = 0, joinSidePeer = 0; string got = null, reply = null;
        host.OnHostStarted.AddListener(t => ticket = t);
        host.OnConnected.AddListener(p => hostSidePeer = p);
        host.OnMessage.AddListener((p, ch, d, r) => { got = Encoding.UTF8.GetString(d); host.Send(p, Encoding.UTF8.GetBytes("ack:" + got)); });
        join.OnConnected.AddListener(p => { joinSidePeer = p; join.Send(p, Encoding.UTF8.GetBytes("hello unity"), 0, true); });
        join.OnMessage.AddListener((p, ch, d, r) => reply = Encoding.UTF8.GetString(d));
        join.OnConnectFailed.AddListener(r => Console.WriteLine("connect failed: " + r));

        host.Host();
        var sw = Stopwatch.StartNew();
        while (sw.ElapsedMilliseconds < 15000 && reply == null)
        {
            Tick(host); Tick(join); // Unity calls the private Update() each frame; we use reflection
            if (ticket != null && !join.IsRunning) join.Join(ticket);
            Thread.Sleep(16);
        }
        host.Shutdown(); join.Shutdown();
        System.IO.File.Delete(System.IO.Path.Combine(UnityEngine.Application.persistentDataPath, host.keyFile));
        bool ok = reply == "ack:hello unity" && hostSidePeer != 0 && joinSidePeer != 0;
        Console.WriteLine(ok ? "PASS (PeerovaBehaviour host/join via stub player loop)" : $"FAIL ticket={ticket != null} got={got} reply={reply}");
        return ok ? 0 : 1;
    }
}
